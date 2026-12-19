# EmergeNYC Livery Studio

Paint your own liveries for EmergeNYC vehicles. You see how a texture wraps around the vehicle before it goes in the game, save templates to paint on, and turn the result into a mod the game loads.

It reads the vehicles from your own copy of the game. No game files are included here, and it never changes the game's files.

## Download

Get `EmergeNYC.Livery.Studio.exe` from the [latest release](https://github.com/Starkka15/emergenyc-livery-studio/releases/latest). There is nothing to install, but you need EmergeNYC 0.9.9 or newer on the same Windows PC.

The exe is not signed, so Windows may warn about an unknown publisher the first time. Choose **More info**, then **Run anyway**, or build it yourself with the steps below.

Found a problem? [Open an issue](https://github.com/Starkka15/emergenyc-livery-studio/issues), say which vehicle you were on, and attach the game's `mods-report.txt` (see [Troubleshooting](#troubleshooting)).

## Which vehicles can be painted

Livery Studio shows every vehicle in the game, but **the game only puts liveries on the vehicles on its own list**. Of the 190 vehicles in the game today, 130 are on it: the FDNY fleet, the NYPD and EMS vehicles, and a few others.

**The town fleets are not on it yet**: every vehicle whose name starts with `MTG` (Montgomery), `MEL` (Melrose), `AME` (Americana), `RID` (Ridgefield), `GUL` (Gull Harbor) or `TAN` (Tannersville), and MERV 650. A livery for one of them loads without errors, and it even shows up in the game's Liveries menu, but the game never paints it on the vehicle. The mod report says so with this warning:

> 'rig' "MTG Engine 701" is not a stock rig of this game version

The game's Mod SDK says the rest of the fleet will follow in a later update. Until then, liveries for those vehicles don't work, and there is nothing Livery Studio can do about it.

## Making a livery

1. Start the exe. It finds the game through Steam. If it can't, it asks you for the folder.
2. Pick a vehicle.
3. Press **Save overlay PNG**. It has a see-through background, so you can add it as the top layer in GIMP or Photoshop and paint underneath.
4. Press **Open texture** and choose your file. Each time you save it, the vehicle updates by itself.
5. Change as many materials as you like on the same vehicle, such as the paint and the license plates. They are listed under **Changed**.
6. Press **Make mod** to save a zip, or to put it straight into your game's `Mods` folder. If you changed more than one vehicle, you can put them all in one mod.

Hide the overlay layer before you export your texture from GIMP or Photoshop.

To take a mod out again, press **My mods** and then **Remove**. It goes to the Recycle Bin, and the original paint is back after a restart. Only mods made with Livery Studio are listed.

### Handy extras

- Click a part of the vehicle to go straight to its texture. Dragging still turns the vehicle.
- Point at the vehicle to see that spot on the texture, or at the texture to see it on the vehicle.
- **Test grid** shows which way up every panel is.
- **Save labeled map** saves a colored, labeled picture of every panel.
- **Show overlaps** marks in red the spots that more than one place on the vehicle shares. Keep lettering and hard edges out of them. With it switched on, the red is also in the PNGs you save.
- **Lines** switches between panel outlines and the full mesh. The overlay is saved the way you see it.
- It opens PNG, JPG, DDS, TGA, BMP and WebP files.

## In the game

- **Where mods go:** `Documents\EmergeNYC\Mods\<mod folder>\mod.json`. The `mod.json` file has to sit directly inside the mod's folder. The game doesn't open zips or look in a folder inside another folder. If you saved a zip, unzip it there.
- **Your livery is on by default.** It appears as soon as the vehicle does. You can change that per vehicle in the game: title screen, **Mods**, **Liveries** tab. There, **Automatic** means mods decide, and **Stock paint** turns liveries off for that vehicle or group.
- **It only changes your own game.** Other players in a room see their own paint, and a livery never stops anyone from joining.
- **NYPD garage skins:** a livery repaints the materials of the skin the car wears. If you switch the car to a different skin in the garage, your livery may seem to disappear. Switch back to the skin you painted.

## Good to know

- Colors and shine are close to the game, not identical.
- On car-paint materials, see-through parts of a texture show the vehicle's paint color in the game. The preview shows that too.
- A livery can change at most 64 materials on one vehicle.
- The game refuses textures over 4096 pixels and shrinks everything else to 2048. **Make mod** caps textures at 4096 for you. The default, 2048, already matches what the game shows.
- Vehicles are found by the game's own vehicle component, so new ones appear by themselves after a game update.
- Some vehicles still contain an older body that is switched off. Those textures are marked "hidden parts only".
- It uses the WebView2 component that comes with Windows 11 and most Windows 10 PCs. Without it, the tool opens in your web browser instead.

## Troubleshooting

If a livery doesn't show up in the game:

1. Check that the vehicle is one the game can paint (see [Which vehicles can be painted](#which-vehicles-can-be-painted)).
2. Check where the mod's folder is (see [In the game](#in-the-game)).
3. Check the Liveries tab in the game's Mods menu, in case that vehicle is set to **Stock paint**.
4. Open the game's report: `%USERPROFILE%\AppData\LocalLow\FlipSwitch Games\EMERGENYC\Mods\mods-report.txt`. It lists every mod, whether it loaded, and any problems, with the file and line.

## Building from source

Needs Windows and Python 3.10 or newer.

```
pip install -r requirements.txt
python studio.py
```

To make the exe: `pip install pyinstaller`, then run `build.cmd`.

## License

GPL-3.0. It uses [three.js](https://threejs.org) (MIT), [UnityPy](https://github.com/K0lb3/UnityPy) (MIT) and [pywebview](https://pywebview.flowrl.com) (BSD). Not affiliated with the makers of EmergeNYC.
