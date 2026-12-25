# Design system

Scope: colors. The look comes from [`prototypes/pellet.html`](prototypes/pellet.html).
Behavior and layout stay in the screen specs.

## Status

accepted

## Tokens

Use the token for its role. Do not add a color or use a token for another role without
changing this file first.

| Token   | Role                                                                        | Light     | Dark      |
| ------- | --------------------------------------------------------------------------- | --------- | --------- |
| `page`  | Page background                                                             | `#dfe9ec` | `#0f1a22` |
| `sheet` | Bubble, picked row, buttons                                                 | `#f8fbfb` | `#17252f` |
| `ink`   | Text, focus ring, bar on the picked row                                     | `#1d2a2e` | `#e6eef0` |
| `soft`  | Muted text, control borders, box outline in dark mode, dashed "Unknown" rim | `#4b5d62` | `#9fb3ba` |
| `line`  | Decorative rules                                                            | `#c3d2d6` | `#2a3c47` |
| `lamp`  | "Needs you", main bubble button, "Working" eyes, logo "o"                   | `#ffc545` | `#ffc545` |
| `dark`  | Text on lamp, unlit hole in the small box                                   | `#1c1510` | `#1c1510` |
| `wood`  | Unassigned box and chart columns                                                             | `#b98a52` | `#96703f` |
| `roof`  | Roof, perch, cord, boards on an ended box                                   | `#3a2c22` | `#594436` |
| `hole`  | Unlit hole in the large box                                                 | `#3b2d22` | `#3b2d22` |
| `count` | Count in the unlit hole, mascot off                                         | `#f4e3c4` | `#f4e3c4` |
| `shade` | Box seam (16%) and rim (28%)                                                | `#000000` | `#000000` |

`hole` and `count` are hardcoded in the prototype. The names are new here.

## Client colors

The user picks one of these per client. They are the same in both modes. In dark mode
the paint and wood on all boxes are dimmed to 86% brightness. Usage bars and chart columns are not dimmed.

| Name   | Value     | Name   | Value     |
| ------ | --------- | ------ | --------- |
| Red    | `#b23a2b` | Teal   | `#1f7168` |
| Blue   | `#2a6da6` | Indigo | `#5558b0` |
| Ochre  | `#8f6410` | Pink   | `#a8386b` |
| Purple | `#84478a` | Slate  | `#59626e` |

## Balance

Aim for the golden ratio on each screen:

- About 62% base: `page`.
- About 24% secondary: `sheet`, `ink`, `soft`, `line`.
- About 14% color: `lamp`, `wood`, `roof`, client colors.

Judge it by eye. Contrast and meaning win over the ratio.

## Rules

- Lamp is the only accent. A fully lit hole in a box means "needs you". Lamp also
  fills the main button in the bubble, the two "Working" eyes and the "o" in the logo.
  Use it nowhere else. Main buttons outside the bubble are filled with `ink`.
- Client colors identify clients. They never show status.
- Text never sits on client paint or wood. The count sits in the hole, not on the paint.
- There are no red, amber or green status colors. State has a shape and a word.
- Color is never the only carrier of meaning.
- Text contrast is 4.5:1 or more, marks and borders 3:1 or more, in both modes.
  `line` is below 3:1, so it never carries meaning or marks the edge of a control.
- In dark mode, every box and its roof have a 1.5 px outline in `soft`. The roof and most
  client colors are below 3:1 against the dark page. Light mode has no outline.
- Exception: a mark may be below 3:1 if text right beside it says the same thing. This
  covers usage bars, chart columns and the hole of a box. It never covers text, controls,
  focus or the picked row.
- Both modes are required. Mode follows the OS.
