# EmergeNYC Livery Studio

See how a texture wraps around an EmergeNYC vehicle before you put it in the game, and save templates to paint on.

It reads the vehicles from your own copy of the game, so no game files are included here, and it never changes the game's files.

## Download

Get `EmergeNYC.Livery.Studio.exe` from the [latest release](https://github.com/Starkka15/emergenyc-livery-studio/releases/latest). There is nothing to install, but you need EmergeNYC 0.9.9 or newer on the same Windows PC.

The exe is not signed, so Windows may warn about an unknown publisher the first time. Choose **More info**, then **Run anyway**, or build it yourself with the steps below.

Found a problem? [Open an issue](https://github.com/Starkka15/emergenyc-livery-studio/issues) and say which vehicle you were on.

## Using it

1. Start the exe. It finds the game through Steam. If it can't, it asks you for the folder.
2. Pick a vehicle.
3. Press **Save overlay PNG**. It has a see-through background, so you can add it as the top layer in GIMP or Photoshop and paint underneath.
4. Press **Open texture** and choose your file. Each time you save it, the vehicle updates by itself.
5. Change as many materials as you like on the same vehicle, such as the paint and the license plates. They are listed under **Changed**.
6. Press **Make mod** to save a zip, or to put it straight into your game's `Mods` folder. If you changed more than one vehicle, you can put them all in one mod.

To take a mod out again, press **My mods** and then **Remove**. It goes to the Recycle Bin, and the original paint is back after a restart. Only mods made with Livery Studio are listed.

Handy extras:

- Click a part of the vehicle to go straight to its texture. Dragging still turns the vehicle.
- Point at the vehicle to see that spot on the texture, or at the texture to see it on the vehicle.
- **Test grid** shows which way up every panel is.
- **Save labeled map** saves a colored, labeled picture of every panel.
- **Show overlaps** marks in red the spots that more than one place on the vehicle shares. Keep lettering and hard edges out of them. With it switched on, the red is also in the PNGs you save.
- **Lines** switches between panel outlines and the full mesh. The overlay is saved the way you see it.
- It opens PNG, JPG, DDS, TGA, BMP and WebP files.

Hide the overlay layer before you export your texture from GIMP.

## Good to know

- Colors and shine are close to the game, not identical.
- Vehicles are found by the game's own vehicle component, so new ones appear by themselves after a game update.
- The game's mod report warns that the town vehicles (Montgomery, Melrose and so on) and the MERV are "not a stock rig". It is only a warning: the mod still loads.
- Some vehicles still contain an older body that is switched off. Those textures are marked "hidden parts only".
- It uses the WebView2 component that comes with Windows 11 and most Windows 10 PCs. Without it, the tool opens in your web browser instead.

## Building from source

Needs Windows and Python 3.10 or newer.

```
pip install -r requirements.txt
python studio.py
```

To make the exe: `pip install pyinstaller`, then run `build.cmd`.

## License

GPL-3.0. It uses [three.js](https://threejs.org) (MIT), [UnityPy](https://github.com/K0lb3/UnityPy) (MIT) and [pywebview](https://pywebview.flowrl.com) (BSD). Not affiliated with the makers of EmergeNYC.
