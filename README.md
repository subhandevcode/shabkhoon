# Shabkhoon (شب خون)

A realistic first-person shooter that runs in the browser. Nothing to install.

**Play it: https://subhandevcode.github.io/shabkhoon/**

You fight beside Captain Zoya and Sergeant Babar through the streets and cotton mill of Bandar Khas, a fictional town.

| Mode | What you do |
|---|---|
| **Dawn Assault** (Subah ka hamla) | Get Farhan out of the cotton mill |
| **Night Raid** (Shabkhoon) | Slip into the mill after dark and stop Bhatti |
| **Hold the Yard** (Date raho) | Wave after wave in the mill yard |

The menus come in Roman Urdu and English.

## Controls

| Key | Action |
|---|---|
| `W A S D` | Move |
| `Shift` | Sprint |
| `C` / `Ctrl` | Crouch, or slide while sprinting |
| `Space` | Jump, climb |
| Left click / right click | Fire / aim |
| `R` | Reload |
| `1 2 3` or mouse wheel | Change weapon |
| `G` | Grenade |
| `V` | Melee |
| `F` (hold) | Doors, charges |
| `N` / `T` | Night vision / torch |
| `Esc` | Pause |

A gamepad and touch controls are supported too.

## Run it on your own computer

Double-clicking `index.html` does not work, because browsers do not let a page opened from disk load its other files. Start a small local server in this folder instead:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`. An internet connection is needed, because three.js and the fonts load from a CDN.

If the game is slow, open Settings and lower Graphics, or add `?q=low` to the end of the address.

## Folders

| Path | What is inside |
|---|---|
| `index.html` | The page: loading screen, menus and HUD layout |
| `js/` | The game code. `main.js` is the starting point |
| `data/` | 3D models, animation and baked lighting |
| `tex/` | Textures. `tex/half/` is the half-size set that small graphics chips use |
| `snd/` | Sounds, voices and music |

There is no build step. The files here are exactly what the browser runs.

## Credits

See [CREDITS.md](CREDITS.md) for the models, textures, sounds and their licences.
