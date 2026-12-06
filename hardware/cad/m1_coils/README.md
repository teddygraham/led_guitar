# M1 test coils: bobbin, holder, winding arbor

Printed parts for the two-string bench rig. `m1_coils.py` is the model
(CadQuery, parameters at the top). `out/` holds the exported STL and STEP files
and line drawings for review.

```
pip install cadquery
python3 m1_coils.py      # prints the fit report, rewrites out/
```

**Not printed or test-fitted yet. Eric reviews the model before printing parts
that go on the guitar.** The two guitar numbers are still guesses, so print the
bobbins first and the holder after measuring.

| File in `out/` | Print | What |
| --- | --- | --- |
| `bobbin_body.stl` | 2, tab down, no supports | Bottom flange with lead tab, and the core |
| `bobbin_top_flange.stl` | 2 plus spares | Washer glued onto the core before winding |
| `coil_holder.stl` | 1, flat side down | Holds both coils under two neighbouring strings |
| `winding_arbor.stl` | 1 | Disc for the winder, keyed to the bobbin's tab |

## Bobbin

5.0 mm tall, 9.5 mm flanges, 3.5 mm winding height, 4.2 mm core around a
3.18 mm magnet (K&J D24, 1/8 in × 1/4 in). The magnet stands 1.35 mm above the
top flange and acts as the pole piece.

- The top flange is a separate washer so the body prints without supports.
- A tab on the bottom flange has two holes to anchor the hookup wires, and a
  slot that lets the start of the winding leave at the core without being
  crushed by the turns above it.
- The core wall is 0.44 mm, one printed line. If it prints badly, raise
  `CORE_D` to 4.6; the estimate then gives about 195 Ω instead of 183 Ω.
- `BORE_CLEARANCE` (0.15 mm) is a guess for a snug magnet fit. Test one body
  and adjust.

Winding estimate printed by the script for 1300 turns of 43 AWG: about 183 Ω,
26 m of wire, building out to 8.5 mm of the 9.5 mm flange. It assumes 0.064 mm
insulated wire and 70 % packing, both guesses, so treat the turn count as the
target and the resistance as a check.

## Holder

A low block with two keyed pockets at the string spacing. Felt goes on its
underside. Nothing is stuck to the guitar. It stays put by the magnets' pull if
the surface under it is steel (a Tele bridge plate usually is, untested here),
and has a slotted ear at each end for an elastic cord around the body if it
does not.

Set these two parameters from the guitar, then rerun the script:

| Parameter | Default | How to measure |
| --- | --- | --- |
| `STRING_SPACING` | 10.5 mm *(guess)* | Centre of string 1 to centre of string 6 where the coils will sit, divided by 5 |
| `STRING_GAP` | 9.0 mm *(guess)* | From the surface the holder sits on up to the underside of the strings. Drill bit shanks make good gauges: the largest one that slides under the string |

The script works out the floor thickness from the gap and prints the result.
With the defaults the magnet passes through the floor and rests on the felt,
leaving 1.65 mm from magnet top to string. Under 0.8 mm it prints a warning;
use a shorter magnet or a spot with more room.

The holder is 13.1 mm long in the string direction and 45.6 mm across
(31.6 mm with `CORD_EARS = False`). Check that it fits where it is meant to go:
on a Telecaster the bridge pickup is slanted, so there is more room between the
pickup and the saddles under the low strings than under the high ones.

## Winding arbor

A 30 mm disc with a recess that drives the bobbin by its tab, a centre hole
for a 1/8 in pin (a drill bit shank), and two M3 slots 20 mm apart. The bolt
pattern is a guess because the winder is not known; double-sided tape on the
flat back works too.
