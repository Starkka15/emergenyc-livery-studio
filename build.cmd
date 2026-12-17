@echo off
python -m PyInstaller --noconfirm --clean --onefile --windowed --icon web\icon.ico --name "EmergeNYC Livery Studio" --add-data "web;web" --add-data "rigs.json;." --collect-all UnityPy --exclude-module fmod_toolkit --exclude-module pyfmodex --collect-all archspec --collect-all texture2ddecoder studio.py
