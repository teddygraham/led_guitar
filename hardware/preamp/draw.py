#!/usr/bin/env python3
"""Draws schematic.svg and breadboard.svg for the M1 two-coil preamp.

Standard library only. Run: python3 draw.py
The breadboard placement list (PLACEMENTS) is the single source for the
drawing and for the hole table printed by `python3 draw.py --table`.
"""
import sys

# ---------------------------------------------------------------- values
RF = "22k"   # gain 23. Use 47k for gain 48.

FONT = 'font-family="Helvetica,Arial,sans-serif"'


class Svg:
    def __init__(self, w, h):
        self.w, self.h, self.items = w, h, []

    def add(self, s):
        self.items.append(s)

    def line(self, x1, y1, x2, y2, stroke="#111", width=1.6, extra=""):
        self.add('<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="%s" stroke-width="%s" '
                 'stroke-linecap="round" %s/>' % (x1, y1, x2, y2, stroke, width, extra))

    def path(self, pts, stroke="#111", width=1.6, fill="none"):
        d = "M" + " L".join("%.1f %.1f" % p for p in pts)
        self.add('<path d="%s" stroke="%s" stroke-width="%s" fill="%s" stroke-linejoin="round" '
                 'stroke-linecap="round"/>' % (d, stroke, width, fill))

    def rect(self, x, y, w, h, stroke="#111", fill="#fff", width=1.6, rx=0):
        self.add('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" stroke="%s" fill="%s" '
                 'stroke-width="%s" rx="%s"/>' % (x, y, w, h, stroke, fill, width, rx))

    def circle(self, x, y, r, fill="#111", stroke="none", width=1):
        self.add('<circle cx="%.1f" cy="%.1f" r="%.1f" fill="%s" stroke="%s" stroke-width="%s"/>' %
                 (x, y, r, fill, stroke, width))

    def text(self, x, y, s, size=13, anchor="start", fill="#111", weight="normal"):
        self.add('<text x="%.1f" y="%.1f" font-size="%s" text-anchor="%s" fill="%s" '
                 'font-weight="%s" %s>%s</text>' % (x, y, size, anchor, fill, weight, FONT, s))

    def save(self, path):
        with open(path, "w") as f:
            f.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d">\n'
                    % (self.w, self.h, self.w, self.h))
            f.write('<rect width="100%" height="100%" fill="#fff"/>\n')
            f.write("\n".join(self.items))
            f.write("\n</svg>\n")


# ------------------------------------------------------------- schematic

def res_h(s, x, y, label, value, length=56):
    """Horizontal resistor centred at (x, y). Returns its two end points."""
    s.rect(x - 18, y - 7, 36, 14)
    s.line(x - length / 2, y, x - 18, y)
    s.line(x + 18, y, x + length / 2, y)
    s.text(x, y - 12, "%s %s" % (label, value), 12, "middle")
    return (x - length / 2, y), (x + length / 2, y)


def res_v(s, x, y, label, value, length=56, side=1):
    s.rect(x - 7, y - 18, 14, 36)
    s.line(x, y - length / 2, x, y - 18)
    s.line(x, y + 18, x, y + length / 2)
    s.text(x + 12 * side, y + 4, "%s %s" % (label, value), 12, "start" if side > 0 else "end")
    return (x, y - length / 2), (x, y + length / 2)


def cap_v(s, x, y, label, value, polarised=False, length=40, side=1):
    s.line(x, y - length / 2, x, y - 4)
    s.line(x, y + 4, x, y + length / 2)
    s.line(x - 11, y - 4, x + 11, y - 4, width=2.2)
    s.line(x - 11, y + 4, x + 11, y + 4, width=2.2)
    if polarised:
        s.text(x - 16, y - 8, "+", 13, "end")
    s.text(x + 16 * side, y + 4, "%s %s" % (label, value), 12, "start" if side > 0 else "end")
    return (x, y - length / 2), (x, y + length / 2)


def cap_h(s, x, y, label, value, length=40):
    s.line(x - length / 2, y, x - 4, y)
    s.line(x + 4, y, x + length / 2, y)
    s.line(x - 4, y - 11, x - 4, y + 11, width=2.2)
    s.line(x + 4, y - 11, x + 4, y + 11, width=2.2)
    s.text(x, y - 16, "%s %s" % (label, value), 12, "middle")
    return (x - length / 2, y), (x + length / 2, y)


def gnd(s, x, y):
    s.line(x, y, x, y + 8)
    s.line(x - 10, y + 8, x + 10, y + 8, width=2)
    s.line(x - 6, y + 12, x + 6, y + 12, width=2)
    s.line(x - 2, y + 16, x + 2, y + 16, width=2)


def tag(s, x, y, name, anchor="end", color="#0a58ca"):
    s.text(x, y + 4, name, 13, anchor, color, "bold")


def dot(s, x, y):
    s.circle(x, y, 3)


def channel(s, ox, oy, ch, pins, adc):
    """One preamp channel. pins = (non-inverting, inverting, output) pin numbers."""
    p_in, n_in, out = pins
    sfx = ch
    # Op-amp triangle.
    ax, ay = ox + 250, oy + 60
    s.path([(ax, ay - 50), (ax, ay + 50), (ax + 90, ay), (ax, ay - 50)], fill="#f6f8fa")
    s.text(ax + 8, ay - 22, "+", 16)
    s.text(ax + 8, ay + 32, "–", 16)
    s.text(ax + 30, ay + 5, "U1%s" % ch, 12)
    s.text(ax - 6, ay - 32, str(p_in), 11, "end", "#666")
    s.text(ax - 6, ay + 22, str(n_in), 11, "end", "#666")
    s.text(ax + 94, ay - 6, str(out), 11, "start", "#666")
    # Coil between VREF and the + input.
    cx = ox + 90
    s.line(ax, ay - 27, cx + 30, ay - 27)
    s.rect(cx - 30, ay - 39, 60, 24, fill="#fff7e6")
    s.text(cx, ay - 23, "coil %s" % ch, 12, "middle")
    s.text(cx, ay - 46, "~180 Ω, twisted pair", 11, "middle", "#666")
    s.line(cx - 30, ay - 27, ox + 30, ay - 27)
    tag(s, ox + 26, ay - 27, "VREF")
    # Bias resistor from + input to VREF.
    bx = ox + 200
    dot(s, bx, ay - 27)
    a, b = res_v(s, bx, ay - 27 - 38, "R3%s" % sfx, "100k", side=-1)
    s.line(bx, ay - 27, *b)
    tag(s, a[0], a[1] - 8, "VREF", "middle")
    # Feedback network.
    ox2 = ax + 130
    s.line(ax + 90, ay, ox2 + 150, ay)
    dot(s, ox2, ay)
    s.line(ox2, ay, ox2, ay + 95)
    a, b = res_h(s, ax + 45, ay + 95, "R4%s" % sfx, RF + " (Rf)", length=ox2 - (ax - 40))
    nx = ax - 40
    s.line(nx, ay + 27, ax, ay + 27)
    s.line(nx, ay + 27, nx, ay + 95)
    dot(s, nx, ay + 95)
    a, b = res_v(s, nx, ay + 95 + 34, "R5%s" % sfx, "1k (Rg)", side=-1)
    c, d = cap_v(s, nx, b[1] + 20, "C3%s" % sfx, "10 µF", polarised=True, side=-1)
    gnd(s, nx, d[1])
    # Output: 1k then 1 uF film to the ADC.
    a, b = res_h(s, ox2 + 60, ay, "R6%s" % sfx, "1k", length=60)
    c, d = cap_h(s, ox2 + 150 + 20, ay, "C4%s" % sfx, "1 µF film")
    s.line(d[0], ay, d[0] + 30, ay)
    tag(s, d[0] + 34, ay, "PCM1808 %s" % adc, "start")


def schematic(path):
    s = Svg(1000, 1080)
    s.text(30, 34, "M1 two-coil preamp: MCP6022, 5 V single supply", 18, weight="bold")
    s.text(30, 56, "Gain = 1 + Rf / Rg.  Rf 22k: gain 23.  Rf 47k: gain 48.  "
           "(22k and 47k in parallel: 16.  In series: 70.)", 13, fill="#333")
    # Supply and VREF block.
    x, y = 60, 120
    s.text(30, 96, "Supply and 2.5 V reference", 14, weight="bold")
    tag(s, x, y, "+5V", "middle", "#b02a37")
    s.line(x, y + 8, x, y + 24)
    a, b = res_v(s, x, y + 52, "R1", "100k")
    dot(s, x, b[1])
    a2, b2 = res_v(s, x, b[1] + 28, "R2", "100k")
    gnd(s, x, b2[1])
    s.line(x, b[1], x + 150, b[1])
    c, d = cap_v(s, x + 110, b[1] + 28, "C1", "22 µF", polarised=True, length=56)
    dot(s, x + 110, b[1])
    gnd(s, x + 110, d[1])
    tag(s, x + 156, b[1], "VREF (2.5 V)", "start")
    # Decoupling.
    dx = 420
    tag(s, dx, y, "+5V", "middle", "#b02a37")
    s.line(dx, y + 8, dx, y + 30)
    s.line(dx, y + 30, dx + 150, y + 30)
    for i, (lab, val, pol) in enumerate((("C2", "100 nF", False), ("C5", "22 µF", True))):
        cx = dx + 150 * i
        c, d = cap_v(s, cx, y + 58, lab, val, polarised=pol, length=56)
        gnd(s, cx, d[1])
    s.text(dx + 290, y + 40, "U1 pin 8 = +5V, pin 4 = GND.", 12, fill="#333")
    s.text(dx + 290, y + 58, "C2 right at the chip.", 12, fill="#333")
    s.text(dx + 290, y + 76, "+5V and GND from the ESP32-S3", 12, fill="#333")
    s.text(dx + 290, y + 94, "board's 5V and GND pins.", 12, fill="#333")

    s.text(30, 330, "Channel A: audio channel 0, the higher-pitched string", 14, weight="bold")
    channel(s, 30, 395, "A", (3, 2, 1), "LIN")
    s.text(30, 700, "Channel B: audio channel 1, the lower-pitched string", 14, weight="bold")
    channel(s, 30, 765, "B", (5, 6, 7), "RIN")
    s.save(path)


# ------------------------------------------------------------ breadboard
# Holes are named like a real breadboard: column letter a-j plus row number.
# Columns a-e of one row are joined, and f-j of one row are joined. Rails:
# L+ and L- run down the left side, R+ and R- down the right side.
#
# (kind, label, value, hole or rail, hole or rail, note)
PLACEMENTS = [
    ("ic", "U1", "MCP6022", "e10", "f13", "pin 1 at e10 (notch towards row 1), pin 8 at f10"),
    ("wire", "W1", "red", "j10", "R+", "chip pin 8 to +5V"),
    ("wire", "W2", "black", "a13", "L-", "chip pin 4 to GND"),
    ("cap", "C2", "100 nF", "g10", "g9", "supply decoupling"),
    ("wire", "W3", "black", "j9", "R-", "C2 to GND"),
    ("ecap", "C5", "22 µF", "R+", "R-", "across the right rails near row 3, + leg in R+"),
    ("res", "R1", "100k", "L+", "a20", "reference divider, top"),
    ("res", "R2", "100k", "b20", "b22", "reference divider, bottom"),
    ("ecap", "C1", "22 µF", "c20", "c22", "+ leg in c20"),
    ("wire", "W4", "black", "a22", "L-", "reference ground"),
    ("wire", "W5", "blue", "e20", "f20", "carries VREF across the centre gap"),
    # Channel A, left half
    ("res", "R3A", "100k", "d12", "d20", "bias, + input A to VREF"),
    ("res", "R4A", RF, "b10", "b11", "Rf A, standing up. Swap for 47k to get gain 48"),
    ("res", "R5A", "1k", "a11", "a6", "Rg A"),
    ("ecap", "C3A", "10 µF", "b6", "b5", "+ leg in b6"),
    ("wire", "W6", "black", "a5", "L-", "C3A to GND"),
    ("res", "R6A", "1k", "c10", "c16", "output A"),
    ("cap", "C4A", "1 µF film", "a16", "a18", "output coupling A"),
    ("off", "OUT A", "green", "e18", "PCM1808 LIN", "to the ADC board"),
    ("off", "COIL A", "twisted pair", "a12", "i20", "either way round for now"),
    # Channel B, right half
    ("res", "R3B", "100k", "g13", "g20", "bias, + input B to VREF"),
    ("res", "R4B", RF, "h11", "h12", "Rf B, standing up. Swap for 47k to get gain 48"),
    ("res", "R5B", "1k", "i12", "i6", "Rg B"),
    ("ecap", "C3B", "10 µF", "g6", "g5", "+ leg in g6"),
    ("wire", "W7", "black", "j5", "R-", "C3B to GND"),
    ("res", "R6B", "1k", "j11", "j16", "output B"),
    ("cap", "C4B", "1 µF film", "h16", "h18", "output coupling B"),
    ("off", "OUT B", "green", "j18", "PCM1808 RIN", "to the ADC board"),
    ("off", "COIL B", "twisted pair", "i13", "h20", "either way round for now"),
    # Rails
    ("wire", "W8", "red", "L+", "R+", "join the + rails (any row, drawn at row 26)"),
    ("wire", "W9", "black", "L-", "R-", "join the - rails (any row, drawn at row 27)"),
    ("off", "+5V", "red", "R+", "ESP32-S3 5V pin", ""),
    ("off", "GND", "black", "R-", "ESP32-S3 GND pin", "also to PCM1808 GND"),
]

PITCH = 30
COLS = "abcdefghij"
ROW0, ROW1 = 1, 28
X0 = 250
Y0 = 120


def col_x(c):
    i = COLS.index(c)
    return X0 + i * PITCH + (PITCH * 1.5 if i >= 5 else 0)


RAIL_X = {"L+": X0 - 3.2 * PITCH, "L-": X0 - 2.2 * PITCH,
          "R-": col_x("j") + 2.2 * PITCH, "R+": col_x("j") + 3.2 * PITCH}

# Row at which a part that ends in a rail is drawn.
RAIL_ROW = {"C5": 3, "R1": 20, "W1": 10, "W2": 13, "W3": 9, "W4": 22, "W6": 5, "W7": 5,
            "W8": 26, "W9": 27, "+5V": 1, "GND": 2}


# Label offsets for parts whose default label position would be covered.
LABEL_POS = {"R3A": (12, 34, "start"), "R3B": (-12, 34, "end"), "R4B": (-12, 5, "end"),
             "R4A": (13, 5, "start"), "C1": (16, 5, "start"), "C3A": (16, -8, "start"),
             "C3B": (16, -8, "start")}


def row_y(r):
    return Y0 + (r - ROW0) * PITCH


def pos(name, near_row=None):
    if name in RAIL_X:
        return RAIL_X[name], row_y(near_row)
    return col_x(name[0]), row_y(int(name[1:]))


def row_of(name):
    return None if name in RAIL_X else int(name[1:])


def is_hole(name):
    return name not in RAIL_X and name[0] in COLS and name[1:].isdigit()


def check_layout():
    """Stops if a hole is used twice or a part's body would lie over a used hole."""
    used = {}
    for kind, label, _, a, b, _ in PLACEMENTS:
        if kind == "ic":
            holes = ["e%d" % r for r in range(10, 14)] + ["f%d" % r for r in range(10, 14)]
        else:
            holes = [h for h in (a, b) if is_hole(h)]
        for h in holes:
            if h in used:
                raise SystemExit("hole %s used by both %s and %s" % (h, used[h], label))
            used[h] = label
    for kind, label, _, a, b, _ in PLACEMENTS:
        if kind in ("res", "cap", "ecap") and is_hole(a) and is_hole(b) and a[0] == b[0]:
            lo, hi = sorted((int(a[1:]), int(b[1:])))
            for r in range(lo + 1, hi):
                h = "%s%d" % (a[0], r)
                if h in used:
                    raise SystemExit("%s lies over hole %s, which %s uses" % (label, h, used[h]))
    return used


def label_text(s, x, y, text, anchor, color="#111", size=12):
    s.add('<text x="%.1f" y="%.1f" font-size="%d" text-anchor="%s" fill="%s" font-weight="bold" '
          'stroke="#fbfaf5" stroke-width="4" paint-order="stroke" %s>%s</text>' %
          (x, y, size, anchor, color, FONT, text))


def breadboard(path):
    check_layout()
    s = Svg(1240, 1010)
    s.text(30, 34, "M1 preamp on a breadboard (rows 1 to 28 shown)", 18, weight="bold")
    s.text(30, 56, "Holes a to e of a row are joined, and f to j of a row are joined. "
           "The chip's notch points to row 1.", 13, fill="#333")
    top, bot = row_y(ROW0) - PITCH, row_y(ROW1) + PITCH
    s.rect(RAIL_X["L+"] - PITCH, top, RAIL_X["R+"] - RAIL_X["L+"] + 2 * PITCH, bot - top,
           stroke="#bbb", fill="#fbfaf5", rx=8)
    for rail, color in (("L+", "#d33"), ("R+", "#d33"), ("L-", "#36c"), ("R-", "#36c")):
        x = RAIL_X[rail]
        s.line(x - 10, top + 8, x - 10, bot - 8, stroke=color, width=1.2)
        s.text(x, top + 16, rail, 11, "middle", color, "bold")
        for r in range(ROW0, ROW1 + 1):
            s.circle(x, row_y(r), 3, fill="#aaa")
    for c in COLS:
        s.text(col_x(c), top + 16, c, 12, "middle", "#666")
        for r in range(ROW0, ROW1 + 1):
            s.circle(col_x(c), row_y(r), 3, fill="#aaa")
    for r in range(ROW0, ROW1 + 1):
        s.text(col_x("e") + PITCH * 1.25, row_y(r) + 4, str(r), 10, "middle", "#999")

    colors = {"red": "#d33", "black": "#222", "blue": "#06c", "green": "#2a8a3e",
              "twisted pair": "#b36b00"}
    board_l = RAIL_X["L+"] - PITCH
    board_r = RAIL_X["R+"] + PITCH
    mid = (col_x("e") + col_x("f")) / 2
    for kind, label, value, a, b, _ in PLACEMENTS:
        if kind == "ic":
            x1, y1 = pos("e10")
            x2, y2 = pos("f13")
            s.rect(x1 - 5, y1 - 12, x2 - x1 + 10, y2 - y1 + 24, fill="#333", stroke="#111", rx=3)
            s.circle((x1 + x2) / 2, y1 - 12, 6, fill="#fbfaf5")
            s.text((x1 + x2) / 2, (y1 + y2) / 2 + 4, "U1", 12, "middle", "#fff", "bold")
            s.circle(x1 + 8, y1 + 1, 2.5, fill="#fff")
            continue
        if kind == "off":
            col = colors[value]
            if label.startswith("COIL"):
                x, y = pos(a)
                s.circle(x, y, 6, fill=col)
                left = x < mid
                label_text(s, x + (-10 if left else 10), y - 9, label + " hot",
                           "end" if left else "start", col, 11)
                x, y = pos(b)
                s.circle(x, y, 6, fill=col)
                first = label.endswith("B")   # B's return is the left one of the pair
                label_text(s, x + (4 if first else -4), y + 20 + (0 if first else 14),
                           label + " return", "end" if first else "start", col, 11)
                continue
            x, y = pos(a, RAIL_ROW.get(label))
            left = x < mid
            ex = board_l - 14 if left else board_r + 14
            s.line(x, y, ex, y, stroke=col, width=3)
            s.circle(x, y, 6, fill=col)
            s.text(ex + (-6 if left else 6), y + 4, "to " + b, 12, "end" if left else "start",
                   col, "bold")
            continue
        r = RAIL_ROW.get(label)
        if r is None:
            r = row_of(a) if row_of(a) is not None else row_of(b)
        x1, y1 = pos(a, r)
        x2, y2 = pos(b, r)
        if kind == "wire":
            s.line(x1, y1, x2, y2, stroke=colors[value], width=3.5)
            s.circle(x1, y1, 5, fill=colors[value])
            s.circle(x2, y2, 5, fill=colors[value])
            continue
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2
        s.line(x1, y1, x2, y2, stroke="#777", width=2)
        s.circle(x1, y1, 4.5, fill="#555")
        s.circle(x2, y2, 4.5, fill="#555")
        vertical = abs(y2 - y1) > abs(x2 - x1)
        if kind == "res":
            span = abs(y2 - y1) if vertical else abs(x2 - x1)
            body = max(14, min(44, span - 14))
            w, h = (14, body) if vertical else (body, 14)
            s.rect(mx - w / 2, my - h / 2, w, h, fill="#d9b98a", stroke="#7a5c2e", rx=4, width=1)
        elif kind == "cap":
            s.rect(mx - 9, my - 9, 18, 18, fill="#e9a23b", stroke="#8a5a00", rx=3, width=1)
        else:
            s.circle(mx, my, 11, fill="#3d5a80", stroke="#1d3557")
            label_text(s, x1 + (-12 if vertical else 0), y1 + (5 if vertical else -9), "+",
                       "start" if vertical else "middle", "#d33", 14)
        left = mx < mid
        if label in LABEL_POS:
            dx, dy, anchor = LABEL_POS[label]
            label_text(s, mx + dx, my + dy, label, anchor)
        elif vertical:
            label_text(s, mx + (-12 if left else 12), my + 4, label, "end" if left else "start")
        else:
            label_text(s, mx, my - 13, label, "middle")

    # Parts list beside the board.
    lx, ly = board_r + 190, 96
    s.text(lx, ly, "Parts", 14, weight="bold")
    ly += 8
    for kind, label, value, a, b, note in PLACEMENTS:
        if kind == "ic":
            text = "U1  MCP6022: pins 1-4 in e10-e13, pins 8-5 in f10-f13"
        elif kind == "wire":
            text = "%s  %s jumper: %s to %s" % (label, value, a, b)
        elif kind == "off":
            text = "%s: %s to %s" % (label, a, b)
        else:
            text = "%s  %s: %s to %s" % (label, value, a, b)
        ly += 24
        s.text(lx, ly, text, 12, fill="#222")
    s.text(30, bot + 34, "Electrolytic + legs are marked with a red +. A resistor between "
           "neighbouring rows (R4A, R4B) stands on end. Swap R4A and R4B to change the gain.",
           12, fill="#333")
    s.save(path)


def table():
    print("| Part | Value | From | To | Note |")
    print("| --- | --- | --- | --- | --- |")
    for kind, label, value, a, b, note in PLACEMENTS:
        if kind == "ic":
            print("| %s | %s | pins 1 to 4 in e10 to e13 | pins 8 to 5 in f10 to f13 | %s |" % (label, value, note))
        else:
            print("| %s | %s | %s | %s | %s |" % (label, value, a, b, note))


if __name__ == "__main__":
    if "--table" in sys.argv:
        table()
    else:
        schematic("schematic.svg")
        breadboard("breadboard.svg")
        print("wrote schematic.svg and breadboard.svg")
