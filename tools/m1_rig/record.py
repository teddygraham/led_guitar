#!/usr/bin/env python3
"""Bench recorder for milestone M1 (two coils, PCM1808, capture firmware).

Talks to firmware/src/main.cpp over USB serial (protocol:
firmware/lib/capture/README.md), saves plucks as WAV files with a manifest in
the format of firmware/test/host/README.md, and runs the note checker on them.

  record.py --port PORT info       what the board reports
  record.py --port PORT level      live level meter (gain setting, tap test)
  record.py --port PORT bleed      pluck one string, see the bleed into the other
  record.py --port PORT session    guided recording into samples/m1/
  record.py check                  run the note checker over samples/m1/
  record.py selftest               test this tool against the simulated device

Needs pyserial for a real board (pip install -r requirements.txt). The
selftest and check commands need only the standard library.
"""
import argparse
import array
import csv
import datetime
import math
import os
import select
import statistics
import struct
import subprocess
import sys
import time
import wave
import zlib

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
HOST_TESTS = os.path.join(REPO, "firmware", "test", "host")
DEFAULT_OUT = os.path.join(REPO, "samples", "m1")

# String 1 is the high E. Same numbers as the note checker's Config::open_hz.
OPEN_HZ = {1: 329.63, 2: 246.94, 3: 196.00, 4: 146.83, 5: 110.00, 6: 82.41}
STRING_NAME = {1: "high E", 2: "B", 3: "G", 4: "D", 5: "A", 6: "low E"}
MAX_FRET = 15            # the host tests cover frets 0 to 15
XTALK_MAX_GAIN = 0.35    # note checker's Config::xtalk_max_gain (a guess)


class ProtocolError(Exception):
    pass


# ------------------------------------------------------------- transports

class SerialTransport:
    def __init__(self, port, baud):
        try:
            import serial
        except ImportError:
            sys.exit("pyserial is missing. Run: pip install -r tools/m1_rig/requirements.txt")
        self.ser = serial.Serial(port, baud, timeout=0.05)
        time.sleep(1.5)  # opening the UART port resets the board; let it boot

    def read(self, n, timeout):
        end = time.monotonic() + timeout
        out = b""
        while len(out) < n and time.monotonic() < end:
            out += self.ser.read(n - len(out))
        return out

    def write(self, data):
        self.ser.write(data)
        self.ser.flush()

    def drain_input(self):
        time.sleep(0.2)
        self.ser.reset_input_buffer()

    def close(self):
        self.ser.close()


class ProcessTransport:
    """A simulated device: a child process with pipes instead of a port."""

    def __init__(self, argv):
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        self.fd = self.proc.stdout.fileno()

    def read(self, n, timeout):
        end = time.monotonic() + timeout
        out = b""
        while len(out) < n:
            left = end - time.monotonic()
            if left <= 0 or not select.select([self.fd], [], [], left)[0]:
                break
            chunk = os.read(self.fd, n - len(out))
            if not chunk:
                break
            out += chunk
        return out

    def write(self, data):
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

    def drain_input(self):
        while self.read(4096, 0.2):
            pass

    def close(self):
        self.proc.kill()
        self.proc.wait()


# ----------------------------------------------------------------- device

class Device:
    def __init__(self, transport):
        self.t = transport
        self.t.write(b"STOP\n")
        self.t.drain_input()
        self.info = self._read_info()
        self.rate = int(self.info["rate"])
        self.channels = int(self.info["channels"])
        if self.channels != 2 or self.info.get("bits") != "16":
            raise ProtocolError("this tool expects 2 channels of 16-bit audio, got %r" % self.info)

    def _line(self, timeout=2.0):
        buf = b""
        end = time.monotonic() + timeout
        while not buf.endswith(b"\n"):
            left = end - time.monotonic()
            if left <= 0:
                raise ProtocolError("no reply from the board (got %r)" % buf)
            buf += self.t.read(1, left)
        return buf.decode("ascii", "replace").strip()

    def _read_info(self):
        self.t.write(b"INFO\n")
        line = self._line()
        parts = line.split()
        if len(parts) < 3 or parts[0] != "LGCAP" or parts[1] != "1":
            raise ProtocolError("unexpected reply to INFO: %r" % line)
        return dict(p.split("=", 1) for p in parts[2:])

    def record(self, seconds, pre_seconds=0.0, trigger=0, wait_timeout=60.0):
        """Returns an array('h') of interleaved samples. trigger=0 starts at once."""
        frames = int(round(seconds * self.rate))
        pre = int(round(pre_seconds * self.rate))
        self.t.write(b"REC %d %d %d\n" % (frames, pre, trigger))
        line = self._line()
        if line != "OK":
            raise ProtocolError("REC refused: %s" % line)
        data = bytearray()
        first = True
        while True:
            header = self.t.read(4, wait_timeout if first else 3.0)
            if len(header) < 4:
                self.t.write(b"STOP\n")
                self.t.drain_input()
                if first:
                    raise TimeoutError("nothing crossed the trigger level")
                raise ProtocolError("the recording stopped arriving")
            first = False
            if header[:2] != b"\xa5\x5a":
                self.t.write(b"STOP\n")
                self.t.drain_input()
                raise ProtocolError("lost sync with the board (bad block header %r)" % header)
            n = struct.unpack("<H", header[2:])[0]
            if n == 0:
                break
            want = n * self.channels * 2
            payload = self.t.read(want, 3.0)
            if len(payload) < want:
                raise ProtocolError("short block from the board")
            data += payload
        status = self._line()
        fields = dict(p.split("=", 1) for p in status.split()[1:] if "=" in p)
        if status.startswith("ERR overflow"):
            raise ProtocolError(
                "the link was too slow for this length: the board's buffer filled after "
                "%.2f s. Record a shorter take or use the native USB port." %
                (int(fields.get("frames", 0)) / self.rate))
        if not status.startswith("END"):
            raise ProtocolError("recording failed: %s" % status)
        if int(fields["frames"]) * self.channels * 2 != len(data):
            raise ProtocolError("frame count mismatch")
        if int(fields["crc"], 16) != (zlib.crc32(bytes(data)) & 0xFFFFFFFF):
            raise ProtocolError("checksum mismatch, the recording was corrupted on the way")
        samples = array.array("h")
        samples.frombytes(bytes(data))
        if sys.byteorder == "big":
            samples.byteswap()
        return samples

    def levels(self):
        """Yields (peak0, rms0, peak1, rms1) about ten times a second."""
        self.t.write(b"LEVEL\n")
        if self._line() != "OK":
            raise ProtocolError("LEVEL refused")
        try:
            while True:
                parts = self._line(timeout=2.0).split()
                if parts and parts[0] == "LVL":
                    yield tuple(int(x) for x in parts[1:5])
        finally:
            self.t.write(b"STOP\n")
            self.t.drain_input()

    def wait_for_quiet(self, level, hold_s=0.4, timeout=20.0):
        quiet = 0
        start = time.monotonic()
        for p0, _, p1, _ in self.levels():
            quiet = quiet + 1 if max(p0, p1) < level else 0
            if quiet >= hold_s * 10:
                return True
            if time.monotonic() - start > timeout:
                return False

    def close(self):
        self.t.close()


# --------------------------------------------------------------- analysis

def dbfs(x):
    return 20.0 * math.log10(max(x, 1e-9) / 32768.0)


def split_channels(samples, swap=False):
    a, b = samples[0::2], samples[1::2]
    return (b, a) if swap else (a, b)


def remove_dc(x):
    m = sum(x) / max(len(x), 1)
    return [v - m for v in x]


def rms(x):
    return math.sqrt(sum(v * v for v in x) / max(len(x), 1))


def find_onset(x, floor):
    """Index of the first sample above max(floor, 10% of the peak)."""
    peak = max(abs(v) for v in x)
    thr = max(floor, 0.1 * peak)
    for i, v in enumerate(x):
        if abs(v) >= thr:
            return i
    return 0


def pitch_error_cents(x, rate, expected_hz):
    """Pitch of x relative to expected_hz, searched within +-150 cents, and the
    clarity (0..1) of that pitch. Normalised autocorrelation, like the checker."""
    best_lag, best = None, -2.0
    lo = int(rate / (expected_hz * 2 ** (150 / 1200.0)))
    hi = int(math.ceil(rate / (expected_hz * 2 ** (-150 / 1200.0))))
    n = len(x) - hi
    if n < 2 * hi:
        return None, 0.0
    scores = {}
    for lag in range(lo, hi + 1):
        num = den = 0.0
        for i in range(0, n, 2):
            a, b = x[i], x[i + lag]
            num += a * b
            den += a * a + b * b
        scores[lag] = 2.0 * num / den if den else 0.0
        if scores[lag] > best:
            best_lag, best = lag, scores[lag]
    lag = float(best_lag)
    if lo < best_lag < hi:  # parabolic refinement
        y0, y1, y2 = scores[best_lag - 1], best, scores[best_lag + 1]
        d = y0 - 2 * y1 + y2
        if d < 0:
            lag += 0.5 * (y0 - y2) / d
    return 1200.0 * math.log2((rate / lag) / expected_hz), best


class Take:
    """One recorded pluck and what the tool measured in it."""

    def __init__(self, samples, rate, played, floor, swap=False):
        self.samples = samples
        self.rate = rate
        ch = [remove_dc(c) for c in split_channels(samples, swap)]
        self.raw_peak = max(abs(v) for v in samples)
        self.peak = [max(abs(v) for v in c) for c in ch]
        own, other = ch[played], ch[1 - played]
        self.onset = find_onset(own, floor)
        self.pluck_ms = 1000.0 * self.onset / rate
        a, b = self.onset + int(0.02 * rate), self.onset + int(0.30 * rate)
        self.own_rms = rms(own[a:b])
        self.other_rms = rms(other[a:b])
        self.bleed_gain = self.other_rms / self.own_rms if self.own_rms else float("inf")
        self.bleed_db = 20.0 * math.log10(max(self.bleed_gain, 1e-9))
        self._own = own

    def pitch(self, expected_hz):
        a = self.onset + int(0.10 * self.rate)
        return pitch_error_cents(self._own[a:a + 4096], self.rate, expected_hz)


def write_wav(path, samples, rate, swap=False):
    if os.path.exists(path):
        raise FileExistsError(path)  # recordings are never overwritten
    if swap:
        a, b = split_channels(samples, True)
        samples = array.array("h", [v for pair in zip(a, b) for v in pair])
    out = array.array("h", samples)
    if sys.byteorder == "big":
        out.byteswap()
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(out.tobytes())


# --------------------------------------------------------------- manifest

def manifest_rows(wav_name, strings, played, fret, pluck_ms):
    """Manifest rows for one take: channel `played` (0 or 1) at `fret`.

    One row says the note should be confirmed on the string that was plucked.
    The others expect a note on the neighbouring string, which stayed silent,
    so they must NOT be confirmed: first the fret that has the same pitch
    there (the hardest bleed case), then the neighbour's open string.
    """
    rows = [(wav_name, played, fret, 1, pluck_ms)]
    other = 1 - played
    hz = OPEN_HZ[strings[played]] * 2 ** (fret / 12.0)
    unison = int(round(12.0 * math.log2(hz / OPEN_HZ[strings[other]])))
    if 0 <= unison <= MAX_FRET:
        rows.append((wav_name, other, unison, 0, pluck_ms))
    if unison != 0:
        rows.append((wav_name, other, 0, 0, pluck_ms))
    return rows


def append_manifest(out_dir, strings, rows):
    path = os.path.join(out_dir, "manifest.csv")
    header = "# open_hz=%s" % ",".join("%.2f" % OPEN_HZ[s] for s in strings)
    if os.path.exists(path):
        with open(path) as f:
            first = f.readline().strip()
        if first != header:
            sys.exit("%s was recorded with other strings (%s). Use another --out folder." % (path, first))
    else:
        with open(path, "w") as f:
            f.write(header + "\n")
            f.write("# strings=%s\n" % ",".join(str(s) for s in strings))
            f.write("wav,expect_channel,expect_fret,should_confirm,pluck_ms\n")
    with open(path, "a") as f:
        for name, ch, fret, confirm, pluck_ms in rows:
            f.write("%s,%d,%d,%d,%.1f\n" % (name, ch, fret, confirm, pluck_ms))


def append_take_log(out_dir, name, string, fret, take):
    path = os.path.join(out_dir, "takes.csv")
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["wav", "string", "fret", "peak_dbfs", "bleed_db", "bleed_gain", "pluck_ms"])
        w.writerow([name, string, fret, "%.1f" % dbfs(max(take.peak)), "%.1f" % take.bleed_db,
                    "%.4f" % take.bleed_gain, "%.1f" % take.pluck_ms])


def write_session_readme(out_dir, args, dev, strings, noise_db):
    path = os.path.join(out_dir, "README.md")
    if os.path.exists(path):
        return
    with open(path, "w") as f:
        f.write("# M1 bench recordings\n\n")
        f.write("- Date: %s\n" % datetime.date.today().isoformat())
        f.write("- Pickup: %s\n" % args.pickup)
        f.write("- Preamp gain: %s\n" % args.gain)
        f.write("- Strings: channel 0 = string %d (%s), channel 1 = string %d (%s)\n" %
                (strings[0], STRING_NAME[strings[0]], strings[1], STRING_NAME[strings[1]]))
        f.write("- Sample rate: %d Hz, 16-bit, board: %s\n" % (dev.rate, dev.info.get("board", "?")))
        f.write("- Noise floor at the start: %.1f and %.1f dBFS RMS\n" % tuple(noise_db))
        f.write("- Notes: %s\n\n" % (args.notes or "none"))
        f.write("Recorded with `tools/m1_rig/record.py session`. `takes.csv` holds the level\n"
                "and bleed measured in each take. Each take is one pluck with the other\n"
                "string muted; the manifest also lists it as a bleed case for the muted\n"
                "string.\n")


# --------------------------------------------------------------- commands

def open_device(args):
    if args.sim:
        return Device(ProcessTransport(args.sim.split()))
    if not args.port:
        sys.exit("give the serial port with --port (on a Mac it looks like /dev/cu.usbmodem1101)")
    return Device(SerialTransport(args.port, args.baud))


def measure_noise(dev, swap):
    samples = dev.record(0.5)
    ch = [remove_dc(c) for c in split_channels(samples, swap)]
    return [rms(c) for c in ch], [max(abs(v) for v in c) for c in ch]


def pick_trigger(args, noise_peak):
    if args.trigger:
        return args.trigger
    return int(min(8000, max(400, 4 * max(noise_peak))))


def cmd_info(args):
    dev = open_device(args)
    for k, v in sorted(dev.info.items()):
        print("%-14s %s" % (k, v))
    print("%-14s %.1f s" % ("buffer", int(dev.info["buffer_frames"]) / dev.rate))
    dev.close()


def bar(db):
    n = int(max(0.0, min(40.0, (db + 80.0) / 2.0)))
    return "#" * n + "." * (40 - n)


def cmd_level(args):
    dev = open_device(args)
    print("Peak level per channel, dBFS. Aim for plucks peaking between -12 and -3. Ctrl-C stops.")
    try:
        for p0, r0, p1, r1 in dev.levels():
            if args.swap:
                p0, r0, p1, r1 = p1, r1, p0, r0
            sys.stdout.write("\rch0 %6.1f %s  ch1 %6.1f %s " % (dbfs(p0), bar(dbfs(p0)), dbfs(p1), bar(dbfs(p1))))
            sys.stdout.flush()
    except KeyboardInterrupt:
        print()
    dev.close()


def cmd_bleed(args):
    dev = open_device(args)
    input("Keep the strings quiet and press Enter to measure the noise floor. ")
    noise_rms, noise_peak = measure_noise(dev, args.swap)
    print("Noise floor: ch0 %.1f dBFS, ch1 %.1f dBFS RMS" % (dbfs(noise_rms[0]), dbfs(noise_rms[1])))
    trigger = pick_trigger(args, noise_peak)
    print("Pluck ONE string at a time with the other muted. Ctrl-C stops.")
    gains = []
    try:
        while True:
            dev.wait_for_quiet(trigger // 2)
            try:
                samples = dev.record(0.6, 0.1, trigger, wait_timeout=120.0)
            except TimeoutError:
                continue
            ch = [remove_dc(c) for c in split_channels(samples, args.swap)]
            played = 0 if max(map(abs, ch[0])) >= max(map(abs, ch[1])) else 1
            take = Take(samples, dev.rate, played, trigger, args.swap)
            gains.append(take.bleed_gain)
            print("  plucked ch%d: peak %.1f dBFS, bleed into ch%d %.1f dB (gain %.3f)" %
                  (played, dbfs(take.peak[played]), 1 - played, take.bleed_db, take.bleed_gain))
    except KeyboardInterrupt:
        print()
    if gains:
        print("Worst bleed gain %.3f. The note checker assumes at most %.2f (xtalk_max_gain)." %
              (max(gains), XTALK_MAX_GAIN))
        print("Note: bleed below the noise floor reads as the noise floor.")
    dev.close()


def record_take(dev, args, strings, played, fret, trigger, out_dir, quiet=False):
    """Records plucks until one passes the checks, saves it, returns the Take."""
    expected_hz = OPEN_HZ[strings[played]] * 2 ** (fret / 12.0)
    while True:
        dev.wait_for_quiet(trigger // 2)
        if not quiet:
            sys.stdout.write("    pluck now... ")
            sys.stdout.flush()
        try:
            samples = dev.record(args.seconds, args.pre, trigger, wait_timeout=args.wait)
        except TimeoutError:
            print("nothing heard, still waiting")
            continue
        take = Take(samples, dev.rate, played, trigger, args.swap)
        problem = None
        cents, clarity = take.pitch(expected_hz)
        if take.raw_peak >= 32000:
            problem = "clipped, pluck softer or lower the gain"
        elif take.peak[played] < take.peak[1 - played]:
            problem = "the other string was louder, wrong string?"
        elif take.peak[played] < 3 * trigger:
            problem = "too quiet"
        elif cents is None or clarity < 0.5 or abs(cents) > 60:
            problem = "that does not sound like fret %d (off by %s cents), check the fret and tuning" % (
                fret, "?" if cents is None else "%+.0f" % cents)
        if problem:
            print("retake: " + problem)
            continue
        n = 1
        while True:
            name = "s%d_f%02d_%02d.wav" % (strings[played], fret, n)
            if not os.path.exists(os.path.join(out_dir, name)):
                break
            n += 1
        write_wav(os.path.join(out_dir, name), samples, dev.rate, args.swap)
        append_manifest(out_dir, strings, manifest_rows(name, strings, played, fret, take.pluck_ms))
        append_take_log(out_dir, name, strings[played], fret, take)
        if not quiet:
            print("saved %s  peak %.1f dBFS  bleed %.1f dB  tuning %+.0f cents" %
                  (name, dbfs(take.peak[played]), take.bleed_db, cents))
        return take


def parse_strings(text):
    strings = [int(s) for s in text.split(",")]
    if len(strings) != 2 or strings[1] != strings[0] + 1 or not 1 <= strings[0] <= 5:
        sys.exit("--strings takes two neighbouring strings, higher-pitched first, such as 1,2 or 5,6")
    return strings


def count_takes(out_dir, string, fret):
    n = 0
    while os.path.exists(os.path.join(out_dir, "s%d_f%02d_%02d.wav" % (string, fret, n + 1))):
        n += 1
    return n


def cmd_session(args):
    strings = parse_strings(args.strings)
    frets = [int(f) for f in args.frets.split(",")]
    if any(f < 0 or f > MAX_FRET for f in frets):
        sys.exit("frets must be between 0 and %d" % MAX_FRET)
    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    dev = open_device(args)

    input("Keep both strings quiet and press Enter to measure the noise floor. ")
    noise_rms, noise_peak = measure_noise(dev, args.swap)
    noise_db = [dbfs(v) for v in noise_rms]
    trigger = pick_trigger(args, noise_peak)
    print("Noise floor %.1f and %.1f dBFS RMS. Trigger level %.1f dBFS." %
          (noise_db[0], noise_db[1], dbfs(trigger)))
    write_session_readme(out_dir, args, dev, strings, noise_db)

    plan = [(ch, f) for ch in (0, 1) for f in frets]
    total = len(plan) * args.takes
    done = sum(min(args.takes, count_takes(out_dir, strings[ch], f)) for ch, f in plan)
    print("%d takes planned, %d already recorded. One clean pluck per take, the other "
          "string muted with a finger. Ctrl-C stops; run again to carry on." % (total, done))
    try:
        for ch, fret in plan:
            have = count_takes(out_dir, strings[ch], fret)
            for k in range(have, args.takes):
                done += 1
                print("[%d/%d] String %d (%s), fret %d, take %d" %
                      (done, total, strings[ch], STRING_NAME[strings[ch]], fret, k + 1))
                record_take(dev, args, strings, ch, fret, trigger, out_dir)
    except KeyboardInterrupt:
        print("\nStopped. Recordings so far are in %s" % out_dir)
        dev.close()
        return
    dev.close()
    print("All takes recorded in %s. Now run: python3 tools/m1_rig/record.py check" % out_dir)


def bleed_summary(out_dir):
    path = os.path.join(out_dir, "takes.csv")
    if not os.path.exists(path):
        return
    with open(path) as f:
        gains = [float(r["bleed_gain"]) for r in csv.DictReader(f)]
    if gains:
        print("Bleed into the muted string over %d takes: median gain %.3f (%.1f dB), worst %.3f "
              "(%.1f dB). The checker assumes at most %.2f." %
              (len(gains), statistics.median(gains), 20 * math.log10(statistics.median(gains)),
               max(gains), 20 * math.log10(max(gains)), XTALK_MAX_GAIN))


def cmd_check(args):
    out_dir = os.path.abspath(args.out)
    if not os.path.exists(os.path.join(out_dir, "manifest.csv")):
        sys.exit("no manifest.csv in %s, record a session first" % out_dir)
    bleed_summary(out_dir)
    return subprocess.call(["make", "-C", HOST_TESTS, "ARGS=--recordings=" + out_dir])


def cmd_selftest(args):
    import tempfile
    subprocess.check_call(["make", "-s", "-C", HOST_TESTS, "build/capture_sim", "build/run_tests"])
    sim = os.path.join(HOST_TESTS, "build", "capture_sim")
    failures = []

    def check(name, ok, detail=""):
        print("  %-58s %s %s" % (name, "ok" if ok else "FAILED", detail))
        if not ok:
            failures.append(name)

    # 1. Protocol basics on a fast link.
    dev = Device(ProcessTransport([sim]))
    check("INFO", dev.rate == 48000 and dev.info["board"] == "sim")
    s = dev.record(0.25)
    check("immediate recording has the requested length", len(s) == 2 * 12000)
    s = dev.record(0.8, 0.2, 2000, wait_timeout=5.0)
    take = Take(s, dev.rate, 0, 2000)
    check("triggered recording keeps the pre-roll", len(s) == 2 * 38400 and 190 <= take.pluck_ms <= 201,
          "(pluck at %.1f ms)" % take.pluck_ms)
    cents, clarity = take.pitch(OPEN_HZ[1])
    check("pitch check finds the open high E", cents is not None and abs(cents) < 10 and clarity > 0.8)
    check("bleed measurement sees the simulated 0.1 crosstalk", 0.05 < take.bleed_gain < 0.2,
          "(gain %.3f)" % take.bleed_gain)
    got = None
    for got in dev.levels():
        break
    check("level meter", got is not None and len(got) == 4)
    dev.t.write(b"BOGUS\n")
    check("unknown command is refused", dev._line().startswith("ERR"))
    dev.close()

    # 2. A link slower than the audio: short takes fit in the buffer, long
    #    ones are reported as an overflow, never silently cut.
    dev = Device(ProcessTransport([sim, "--link-bytes-per-s=92160", "--buffer-frames=48000"]))
    s = dev.record(1.0)
    check("slow link, take that fits the buffer", len(s) == 2 * 48000)
    try:
        dev.record(4.0)
        check("slow link, overlong take reports overflow", False)
    except ProtocolError as e:
        check("slow link, overlong take reports overflow", "too slow" in str(e))
    s = dev.record(0.25)
    check("recording works again after an overflow", len(s) == 2 * 12000)
    dev.close()

    # 3. End to end: record takes, write the manifest, replay them through
    #    the note checker. The audio is the synthesized placeholder model.
    with tempfile.TemporaryDirectory() as tmp:
        ns = argparse.Namespace(seconds=1.2, pre=0.2, wait=5.0, swap=False)
        dev = Device(ProcessTransport([sim, "--period-s=1.5"]))
        for _ in range(2):
            record_take(dev, ns, [1, 2], 0, 0, 2000, tmp, quiet=True)
        dev.close()
        dev = Device(ProcessTransport([sim, "--period-s=1.5", "--channel=1", "--hz=329.63"]))
        record_take(dev, ns, [1, 2], 1, 5, 2000, tmp, quiet=True)
        dev.close()
        with open(os.path.join(tmp, "manifest.csv")) as f:
            rows = [l for l in f if l[0] not in "#w"]
        check("manifest has confirm and bleed rows", len(rows) == 8, "(%d rows)" % len(rows))
        r = subprocess.run([os.path.join(HOST_TESTS, "build", "run_tests"), "--cases=2",
                            "--recordings=" + tmp], capture_output=True, text=True)
        line = [l for l in r.stdout.splitlines() if "correct notes" in l and "confirmed" in l]
        check("note checker replays the recordings and passes",
              r.returncode == 0 and bool(line) and "confirmed 100.0% of 3" in line[-1] and
              "false hits 0.0% of 5" in line[-1], line[-1].strip() if line else r.stdout[-300:])

    print("selftest: %s" % ("FAILED: " + ", ".join(failures) if failures else "all passed"))
    return 1 if failures else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", help="serial port of the board")
    ap.add_argument("--baud", type=int, default=921600, help="only matters on the UART port")
    ap.add_argument("--sim", help="command line of a simulated device, instead of --port")
    ap.add_argument("--swap", action="store_true", help="swap the two channels (if the tap test shows them reversed)")
    ap.add_argument("--trigger", type=int, default=0, help="trigger level 1..32767, default: from the noise floor")
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("info")
    sub.add_parser("level")
    sub.add_parser("bleed")
    s = sub.add_parser("session")
    s.add_argument("--strings", default="1,2", help="the two strings, channel 0 first (default 1,2 = high E and B)")
    s.add_argument("--frets", default="0,1,3,5,7,8,10,12")
    s.add_argument("--takes", type=int, default=3, help="takes per string and fret")
    s.add_argument("--seconds", type=float, default=1.5, help="length of each recording")
    s.add_argument("--pre", type=float, default=0.2, help="seconds kept from before the pluck")
    s.add_argument("--wait", type=float, default=60.0, help="seconds to wait for a pluck")
    s.add_argument("--out", default=DEFAULT_OUT)
    s.add_argument("--pickup", default="two DIY coils, 43 AWG, 1300 turns (see docs/m1-bench.md)")
    s.add_argument("--gain", default="not recorded", help="preamp gain used, for the session README")
    s.add_argument("--notes", default="")
    c = sub.add_parser("check")
    c.add_argument("--out", default=DEFAULT_OUT)
    sub.add_parser("selftest")
    args = ap.parse_args()
    try:
        return {"info": cmd_info, "level": cmd_level, "bleed": cmd_bleed, "session": cmd_session,
                "check": cmd_check, "selftest": cmd_selftest}[args.command](args) or 0
    except ProtocolError as e:
        sys.exit("error: %s" % e)


if __name__ == "__main__":
    sys.exit(main())
