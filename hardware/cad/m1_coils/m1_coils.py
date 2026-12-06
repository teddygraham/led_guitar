"""M1 test coils: bobbin, removable two-coil holder and winding arbor.

CadQuery model. Run `python3 m1_coils.py` to print the fit report and write
STL and STEP files to out/. Needs `pip install cadquery`.

All dimensions in millimetres. Change the parameters below, not the geometry.
Values marked GUESS have not been measured on Eric's guitar or printer.
"""
import math
import os

import cadquery as cq

# ----------------------------------------------------------------- guitar
# Measure these on the test guitar (docs/m1-bench.md says how).
STRING_SPACING = 10.5   # centre to centre at the coils. GUESS: Fender American
                        # 6-saddle Tele bridges are usually 2-1/16 in (52.4 mm)
                        # E to E, which is 10.48 per string. Not on Fender's
                        # spec page for the Ultra.
STRING_GAP = 9.0        # surface the holder sits on, up to the underside of
                        # the strings. GUESS.
NUM_COILS = 2

# ----------------------------------------------------------------- magnet
# K&J Magnetics D24: 1/8 in diameter x 1/4 in long, axially magnetised.
MAGNET_D = 3.175
MAGNET_LEN = 6.35

# ----------------------------------------------------------------- bobbin
BORE_CLEARANCE = 0.15   # added to the magnet diameter. GUESS, depends on the printer
CORE_D = 4.2            # outside diameter of the winding core
FLANGE_D = 9.5
FLANGE_T = 0.75
WINDING_H = 3.5         # between the flanges
TAB_LEN = 4.0           # lead-wire tab, measured past the flange edge
TAB_W = 6.0
LEAD_HOLE_D = 1.3       # two holes for 26 AWG hookup wire
START_SLOT_W = 0.7      # slot in the bottom flange for the start of the winding
TOP_FLANGE_FIT = 0.10   # clearance of the separate top flange on the core

# Winding estimate only (not used for geometry).
WIRE_D_INSULATED = 0.064     # 43 AWG single build, GUESS from wire tables
WIRE_OHM_PER_M = 7.03        # 43 AWG copper at 20 C, from wire tables
TURNS = 1300

# ----------------------------------------------------------------- holder
FELT_T = 1.0            # felt stuck under the holder (to the print, not the guitar)
POLE_CLEARANCE = 1.5    # wanted gap from magnet top to string. GUESS
MIN_FLOOR = 0.8
POCKET_FIT = 0.3        # clearance around the bobbin in its pocket
POCKET_DEPTH = 2.5
WALL = 1.5
CORD_EARS = True        # slotted ears for an elastic cord around the body
EAR_LEN = 7.0
EAR_T = 2.0
CORD_SLOT_W = 3.0

# ------------------------------------------------------------------ arbor
ARBOR_D = 30.0
ARBOR_T = 5.0
ARBOR_BOLT_SPACING = 20.0   # two M3 slots. GUESS, Eric's winder is unknown
PIN_D = 3.175               # 1/8 in rod or drill-bit shank as the centre pin

BOBBIN_H = 2 * FLANGE_T + WINDING_H
BORE_D = MAGNET_D + BORE_CLEARANCE


def tab_outline(grow=0.0):
    """Flange circle plus the lead tab pointing along +X, as a 2D sketch solid."""
    r = FLANGE_D / 2 + grow
    circle = cq.Workplane("XY").circle(r)
    tab = (cq.Workplane("XY")
           .center((r + TAB_LEN + grow) / 2, 0)
           .rect(r + TAB_LEN + grow, TAB_W + 2 * grow))
    return circle, tab


def bobbin_body():
    """Bottom flange with lead tab, plus the core. Prints flat, no supports."""
    circle, tab = tab_outline()
    base = circle.extrude(FLANGE_T).union(tab.extrude(FLANGE_T))
    core = cq.Workplane("XY").circle(CORE_D / 2).extrude(BOBBIN_H)
    body = base.union(core)
    body = body.cut(cq.Workplane("XY").circle(BORE_D / 2).extrude(BOBBIN_H))
    # Lead-wire anchor holes in the tab.
    x = FLANGE_D / 2 + TAB_LEN / 2
    for y in (-TAB_W / 4, TAB_W / 4):
        body = body.cut(cq.Workplane("XY").center(x, y).circle(LEAD_HOLE_D / 2).extrude(FLANGE_T))
    # Slot for the start of the winding: from the core out towards the tab,
    # so the inner end of the wire is not crushed by the turns above it.
    slot_len = FLANGE_D / 2 - CORE_D / 2
    body = body.cut(cq.Workplane("XY")
                    .center(CORE_D / 2 + slot_len / 2, TAB_W / 4)
                    .rect(slot_len, START_SLOT_W).extrude(FLANGE_T))
    return body


def bobbin_top_flange():
    """Separate washer, glued on the core with thin CA before winding."""
    return (cq.Workplane("XY").circle(FLANGE_D / 2)
            .circle(CORE_D / 2 + TOP_FLANGE_FIT / 2).extrude(FLANGE_T))


def bobbin_assembled():
    return bobbin_body().union(bobbin_top_flange().translate((0, 0, BOBBIN_H - FLANGE_T)))


def holder_fit():
    """Works out the floor thickness from the string gap. Returns a dict."""
    floor = STRING_GAP - FELT_T - MAGNET_LEN - POLE_CLEARANCE
    through = False
    if floor < MIN_FLOOR:
        # Not enough height: let the magnet pass through the floor and rest
        # on the felt.
        floor = MIN_FLOOR
        through = True
        clearance = STRING_GAP - FELT_T - MAGNET_LEN
    else:
        clearance = POLE_CLEARANCE
    return {
        "floor": floor,
        "magnet_through_floor": through,
        "pole_clearance": clearance,
        "bobbin_top_to_string": STRING_GAP - FELT_T - floor - BOBBIN_H,
        "ok": clearance >= 0.8,
    }


def coil_x(i):
    return (i - (NUM_COILS - 1) / 2) * STRING_SPACING


def holder():
    fit = holder_fit()
    floor = fit["floor"]
    height = floor + POCKET_DEPTH
    span = (NUM_COILS - 1) * STRING_SPACING
    length = span + FLANGE_D + 2 * TAB_LEN + 2 * WALL + 2 * POCKET_FIT
    depth = FLANGE_D + 2 * WALL + 2 * POCKET_FIT
    body = cq.Workplane("XY").box(length, depth, height, centered=(True, True, False))
    body = body.edges("|Z").fillet(1.0)
    if CORD_EARS:
        for sign in (-1, 1):
            ear = (cq.Workplane("XY")
                   .center(sign * (length / 2 + EAR_LEN / 2 - 0.5), 0)
                   .rect(EAR_LEN + 1.0, depth).extrude(EAR_T))
            slot = (cq.Workplane("XY")
                    .center(sign * (length / 2 + EAR_LEN / 2), 0)
                    .rect(CORD_SLOT_W, depth - 4.0).extrude(EAR_T))
            body = body.union(ear).cut(slot)
    for i in range(NUM_COILS):
        x = coil_x(i)
        # The outer coils have their lead tabs pointing outwards.
        flip = i < NUM_COILS / 2
        circle, tab = tab_outline(POCKET_FIT)
        pocket = circle.extrude(POCKET_DEPTH).union(tab.extrude(POCKET_DEPTH))
        # Wire exit: open the end wall above the tab.
        exit_len = WALL + 1.0
        exit_slot = (cq.Workplane("XY")
                     .center(FLANGE_D / 2 + TAB_LEN + POCKET_FIT + WALL - exit_len / 2 + 0.01, 0)
                     .rect(exit_len, 3.0).extrude(POCKET_DEPTH))
        pocket = pocket.union(exit_slot)
        if flip:
            pocket = pocket.mirror("YZ")
        body = body.cut(pocket.translate((x, 0, floor)))
        if fit["magnet_through_floor"]:
            body = body.cut(cq.Workplane("XY").center(x, 0).circle(BORE_D / 2 + 0.2).extrude(floor))
    return body


def winding_arbor():
    """Disc for the winder's faceplate. The bobbin sits tab-down in a keyed
    recess and is centred by a 1/8 in pin through its bore."""
    disc = cq.Workplane("XY").circle(ARBOR_D / 2).extrude(ARBOR_T)
    circle, tab = tab_outline(0.15)
    recess = circle.extrude(FLANGE_T).union(tab.extrude(FLANGE_T))
    disc = disc.cut(recess.translate((0, 0, ARBOR_T - FLANGE_T)))
    disc = disc.cut(cq.Workplane("XY").circle(PIN_D / 2 + 0.05).extrude(ARBOR_T))
    for sign in (-1, 1):
        disc = disc.cut(cq.Workplane("XY").center(0, sign * ARBOR_BOLT_SPACING / 2)
                        .slot2D(6.0, 3.4, 90).extrude(ARBOR_T))
    return disc


def winding_estimate():
    """Rough resistance and fill for TURNS turns. An estimate, not a measurement."""
    # Random (scatter) winding packs to roughly 60 to 75 % of square packing.
    packing = 0.7
    used = TURNS * WIRE_D_INSULATED ** 2 / packing
    build = used / WINDING_H                      # radial build-up
    mean_d = CORE_D + build
    length_m = TURNS * math.pi * mean_d / 1000.0
    return {
        "outer_d": CORE_D + 2 * build,
        "wire_m": length_m,
        "ohms": length_m * WIRE_OHM_PER_M,
    }


def report():
    fit = holder_fit()
    est = winding_estimate()
    lines = [
        "Bobbin: %.2f tall, core %.2f, bore %.2f, core wall %.2f, flanges %.1f" %
        (BOBBIN_H, CORE_D, BORE_D, (CORE_D - BORE_D) / 2, FLANGE_D),
        "Magnet stands %.2f above the bobbin top" % (MAGNET_LEN - BOBBIN_H),
        "Winding estimate for %d turns: %.0f ohm, %.1f m of wire, builds out to %.1f of the "
        "%.1f flange diameter" %
        (TURNS, est["ohms"], est["wire_m"], est["outer_d"], FLANGE_D),
        "Holder for string spacing %.2f and string gap %.1f:" % (STRING_SPACING, STRING_GAP),
        "  floor %.2f, magnet %s" %
        (fit["floor"], "passes through the floor and rests on the felt"
         if fit["magnet_through_floor"] else "sits on the floor"),
        "  magnet top to string: %.2f   bobbin top to string: %.2f" %
        (fit["pole_clearance"], fit["bobbin_top_to_string"]),
    ]
    if not fit["ok"]:
        lines.append("  TOO TIGHT: less than 0.8 under the string. Use a shorter magnet "
                     "(K&J D22 is 1/8 in long) or a spot with a bigger gap.")
    bb = holder().val().BoundingBox()
    lines.append("  footprint %.1f across the strings x %.1f along them, %.1f high" %
                 (bb.xlen, bb.ylen, bb.zlen))
    return "\n".join(lines)


PARTS = {
    "bobbin_body": bobbin_body,
    "bobbin_top_flange": bobbin_top_flange,
    "coil_holder": holder,
    "winding_arbor": winding_arbor,
}


def preview(path):
    """Line drawings of the parts for review (SVG)."""
    fit = holder_fit()
    asm = holder()
    for i in range(NUM_COILS):
        b = bobbin_assembled()
        if i < NUM_COILS / 2:
            b = b.mirror("YZ")
        asm = asm.union(b.translate((coil_x(i), 0, fit["floor"])))
    views = [("holder_with_coils", asm, (1, -1.2, 0.9)), ("holder_top", asm, (0, 0, 1)),
             ("bobbin", bobbin_assembled(), (1, -1, 0.7)), ("winding_arbor", winding_arbor(), (1, -1, 0.9))]
    for name, shape, direction in views:
        cq.exporters.export(shape, os.path.join(path, "preview_%s.svg" % name),
                            opt={"projectionDir": direction, "width": 700, "height": 450,
                                 "showAxes": False})


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
    os.makedirs(out, exist_ok=True)
    print(report())
    for name, make in PARTS.items():
        shape = make()
        cq.exporters.export(shape, os.path.join(out, name + ".stl"), tolerance=0.01, angularTolerance=0.1)
        cq.exporters.export(shape, os.path.join(out, name + ".step"))
        print("wrote out/%s.stl and .step" % name)
    preview(out)
