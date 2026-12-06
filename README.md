# led_guitar

Proof of concept for an LED fretboard guitar: a self-built Telecaster-style
guitar that lights the next note on the fretboard, confirms what was played
with a hex (per-string) pickup, and plays cached songs sent from a companion
app over Bluetooth.

- Build plan: https://claude.ai/artifact/BDWxQV11Q5JEx6rvvhwxpc
- Concept and architecture: https://claude.ai/artifact/7U7wYDgAuvLDMXQXf2PtXc
- Spec (source of truth for formats, protocol, colors, pins): [docs/spec/](docs/spec/)

## Layout

```
docs/spec/       note format, BLE commands, colors, pin map
protocol/        empty until M1 passes; later one schema that generates both sides
firmware/        ESP32-S3 firmware (PlatformIO) and host unit tests
app/             companion app and device simulator
hardware/pcb/    KiCad projects and fab outputs
hardware/cad/    CAD files, printable STLs, parametric scripts
tools/           song encoder, sample recorder, hardware-in-the-loop runner
samples/         recorded string audio used by tests
```

## Status

Milestone M0 (spec and repo). See the build plan for M0 to M7.
