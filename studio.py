"""EmergeNYC Livery Studio: preview and map vehicle textures in 3D.

The window shows a page that this program serves to this computer only.
"""
import argparse, ctypes, io, json, mimetypes, os, re, secrets, sys, threading, webbrowser, zipfile
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from PIL import Image

import gamedata

HERE = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(HERE, "web")
HOME = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "EmergeNYC Livery Studio")
IMAGES = (".png", ".jpg", ".jpeg", ".dds", ".tga", ".bmp", ".webp")
TOKEN = secrets.token_urlsafe(18)  # only the page this program opens may use the API
MAX_BODY = 200 << 20
GAME = WINDOW = START_PATH = None
MADE = "Made with EmergeNYC Livery Studio."
OPENING = threading.Lock()
PICKED = {}  # id -> path the user chose in the file dialog


def documents():
    buf = ctypes.create_unicode_buffer(260)
    ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf)
    return buf.value or os.path.join(os.path.expanduser("~"), "Documents")


class OpenFileName(ctypes.Structure):
    _fields_ = [("lStructSize", wintypes.DWORD), ("hwndOwner", wintypes.HWND), ("hInstance", wintypes.HINSTANCE),
                ("lpstrFilter", wintypes.LPCWSTR), ("lpstrCustomFilter", wintypes.LPWSTR), ("nMaxCustFilter", wintypes.DWORD),
                ("nFilterIndex", wintypes.DWORD), ("lpstrFile", wintypes.LPWSTR), ("nMaxFile", wintypes.DWORD),
                ("lpstrFileTitle", wintypes.LPWSTR), ("nMaxFileTitle", wintypes.DWORD), ("lpstrInitialDir", wintypes.LPCWSTR),
                ("lpstrTitle", wintypes.LPCWSTR), ("Flags", wintypes.DWORD), ("nFileOffset", wintypes.WORD),
                ("nFileExtension", wintypes.WORD), ("lpstrDefExt", wintypes.LPCWSTR), ("lCustData", wintypes.LPARAM),
                ("lpfnHook", ctypes.c_void_p), ("lpTemplateName", wintypes.LPCWSTR), ("pvReserved", ctypes.c_void_p),
                ("dwReserved", wintypes.DWORD), ("FlagsEx", wintypes.DWORD)]


def file_dialog(title, kinds, name="", save=False):
    """The normal Windows open or save window. Returns a path, or None if it was closed."""
    buf = ctypes.create_unicode_buffer(name, 4096)
    o = OpenFileName()
    o.lStructSize = ctypes.sizeof(OpenFileName)
    o.hwndOwner = ctypes.windll.user32.GetForegroundWindow()
    o.lpstrFilter = kinds + "\0All files\0*.*\0\0"
    o.lpstrFile = ctypes.cast(buf, wintypes.LPWSTR)
    o.nMaxFile = 4096
    o.lpstrTitle = title
    o.lpstrDefExt = os.path.splitext(name)[1].lstrip(".") or None
    o.Flags = 0x00080000 | 0x00000800 | 0x00000008 | (0x00000002 if save else 0x00001000)  # ask before replacing / must exist
    dll = ctypes.windll.comdlg32
    return buf.value if (dll.GetSaveFileNameW if save else dll.GetOpenFileNameW)(ctypes.byref(o)) else None


def settings(**change):
    """Read the saved settings, after applying any change."""
    path = os.path.join(HOME, "settings.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    if change:
        data.update(change)
        os.makedirs(HOME, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=1)
    return data


def open_game(path):
    global GAME
    with open(os.path.join(HERE, "rigs.json"), encoding="utf-8") as f:
        rigs = json.load(f)
    game = gamedata.Game(path, os.path.join(HOME, "cache"), rigs)
    game.roots()
    GAME = game


def to_png(src):
    im = Image.open(src)
    im.load()
    b = io.BytesIO()
    im.convert("RGBA").save(b, "PNG", compress_level=1)
    return b.getvalue()


def slug(s):
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def build_mod(d, data):
    """Return (mod id, {relative path: bytes}) in the game's own mod layout. `data` is every image back to back."""
    author, name = slug(d["author"]) or "me", d["name"].strip() or "My livery"
    mod_id = f"{author}.{slug(name) or 'livery'}"
    # the game refuses textures over 4096 px and shrinks the rest to 2048 when it loads them
    limit, files, at = min(int(d.get("size") or 4096), 4096), {}, 0

    def dump(o):
        return json.dumps(o, indent=2, ensure_ascii=False).encode()

    def free(folder, stem, ext):
        """A file name nothing else in this mod uses."""
        n, path = 1, f"{folder}/{stem}{ext}"
        while path in files:
            n += 1
            path = f"{folder}/{stem}_{n}{ext}"
        return path

    for v in d["vehicles"]:
        if len(v["materials"]) > 64:
            raise ValueError(f"{v['name']}: a livery can change at most 64 materials, this one changes {len(v['materials'])}")
        car, materials = slug(v["name"]) or "vehicle", []
        for m in v["materials"]:
            im = Image.open(io.BytesIO(data[at:at + m["bytes"]])).convert("RGBA")
            at += m["bytes"]
            if limit and max(im.size) > limit:  # only ever shrink, and keep the shape
                k = limit / max(im.size)
                im = im.resize([max(4, round(x * k / 4) * 4) for x in im.size], Image.LANCZOS)
            b = io.BytesIO()
            im.save(b, "PNG", compress_level=6)
            tex = free("textures", f"{car}_{slug(m['material']) or 'texture'}", ".png")
            files[tex] = b.getvalue()
            materials.append(dict(material=m["material"], albedo=tex))
        if materials:
            files[free("defs/liveries", car, ".json")] = dump(dict(name=name, default=True, targets=dict(rig=v["name"]), materials=materials))
    if not files:
        raise ValueError("nothing has been changed yet")
    cars = ", ".join(v["name"] for v in d["vehicles"] if v["materials"])
    manifest = dict(api=1, id=mod_id, name=name, version="1.0.0", authors=[d["author"].strip() or "me"],
                    description=f"Livery for {cars}. {MADE}", scope="local")
    return mod_id, {"mod.json": dump(manifest), **files}


def mods_dir():
    return os.path.join(documents(), "EmergeNYC", "Mods")


def read_json(path):
    with open(path, encoding="utf-8-sig") as f:
        return json.load(f)


def our_mod(root):
    """What is in a mod made with this tool, or None for anything else."""
    try:
        if os.path.realpath(root) != os.path.join(os.path.realpath(os.path.dirname(root)), os.path.basename(root)):
            return None  # a link to some other folder
        info = read_json(os.path.join(root, "mod.json"))
        if MADE not in info["description"]:
            # The first builds did not sign their mods: accept only exactly what they wrote.
            found = [os.path.relpath(os.path.join(d, f), root).replace("\\", "/") for d, _, fs in os.walk(root) for f in fs]
            if not info["description"].startswith("Livery for ") or not all(re.fullmatch(r"mod\.json|defs/liveries/\w+\.json|textures/\w+\.png", f) for f in found):
                return None
        folder = os.path.join(root, "defs", "liveries")
        cars = [read_json(os.path.join(folder, f))["targets"]["rig"] for f in sorted(os.listdir(folder)) if f.endswith(".json")]
        return dict(id=os.path.basename(root), name=str(info["name"]), author=", ".join(map(str, info.get("authors", []))), vehicles=cars)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def my_mods():
    try:
        found = [our_mod(e.path) for e in os.scandir(mods_dir()) if e.is_dir()]
    except OSError:
        return []
    return sorted(filter(None, found), key=lambda m: m["name"].lower())


class ShFileOp(ctypes.Structure):
    _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR), ("fFlags", ctypes.c_ushort),
                ("fAnyOperationsAborted", wintypes.BOOL), ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", wintypes.LPCWSTR)]


def recycle(path):
    """Move a folder to the Recycle Bin. Windows asks first if it would have to delete it for good."""
    op = ShFileOp(hwnd=ctypes.windll.user32.GetForegroundWindow(), wFunc=3, pFrom=os.path.abspath(path) + "\0", fFlags=0x40 | 0x10 | 0x4 | 0x4000)
    if ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) or op.fAnyOperationsAborted or os.path.exists(path):
        raise OSError("Windows could not remove it. If the game is open, close it and try again.")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, data, kind="application/json", code=200, **extra):
        if not isinstance(data, (bytes, bytearray)):
            data = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in extra.items():
            self.send_header(k.replace("_", "-"), v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.route("get")

    def do_POST(self):
        self.route("post")

    def route(self, method):
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size > MAX_BODY:
                self.close_connection = True
                return self.send({"error": "that file is too big"}, code=413)
            body = self.rfile.read(size) if size else b""
            if (self.headers.get("Host") or "").rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):
                return self.send({"error": "not allowed"}, code=403)
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if not u.path.startswith("/api/"):
                return self.static(u.path)
            if not secrets.compare_digest(q.get("t", "").encode(), TOKEN.encode()):
                return self.send({"error": "not allowed"}, code=403)
            fn = getattr(self, f"{method}_{u.path[5:]}", None)
            return fn(q, body) if fn else self.send({"error": "unknown request"}, code=404)
        except (BrokenPipeError, ConnectionError):
            pass
        except ValueError as e:  # these are written for the user
            self.send({"error": str(e)}, code=400)
        except Exception as e:
            self.send({"error": f"{type(e).__name__}: {e}"}, code=500)

    def static(self, path):
        p = os.path.normpath(os.path.join(WEB, path.lstrip("/") or "index.html"))
        if not p.startswith(WEB + os.sep) or not os.path.isfile(p):
            return self.send(b"not found", "text/plain", 404)
        with open(p, "rb") as f:
            data = f.read()
        kind = "text/javascript" if p.endswith(".js") else mimetypes.guess_type(p)[0] or "application/octet-stream"
        self.send(data, kind + ("; charset=utf-8" if kind.startswith("text/") else ""))

    # ---- api ---------------------------------------------------------------
    def get_vehicles(self, q, body):
        with OPENING:
            if GAME is None and START_PATH:
                open_game(START_PATH)
        if GAME is None:
            return self.send({"missing": True, "canChoose": WINDOW is not None})
        self.send({"author": settings().get("author", ""), "game": GAME.path, "mods": mods_dir(),
                   "vehicles": [{"name": n, "note": GAME.group(n)} for n in sorted(GAME.roots(), key=str.lower)]})

    def get_vehicle(self, q, body):
        head, blob = GAME.vehicle(q["name"])
        if q.get("part") == "bin":
            return self.send(blob, "application/octet-stream")
        self.send(head)

    def get_texture(self, q, body):
        self.send(GAME.texture_png(q["file"], q["id"], int(q.get("max", 0))), "image/png")

    def post_pick(self, q, body):
        p = file_dialog("Choose a texture (it reloads each time you save it)", "Textures\0" + ";".join("*" + e for e in IMAGES))
        if not p:
            return self.send({})
        key = secrets.token_hex(6)
        PICKED[key] = p
        self.send({"id": key, "name": os.path.basename(p)})

    def post_folder(self, q, body):
        """Let the user point at the game when Steam does not know where it is."""
        import webview
        got = WINDOW.create_file_dialog(webview.FileDialog.FOLDER)
        if not got:
            return self.send({})
        if not gamedata.is_game(got[0]):
            return self.send({"error": "That folder does not have EmergeNYC in it. Choose the folder with EMERGENYC.exe."}, code=400)
        with OPENING:
            open_game(got[0])
        settings(game=got[0])
        self.send({"ok": True})

    def post_save(self, q, body):
        name = re.sub(r'[<>:"/\\|?*]+', "_", q["name"])
        ext = os.path.splitext(name)[1].lstrip(".")
        p = file_dialog("Save", f"{ext.upper()} file\0*.{ext}", name, save=True)
        if p:
            with open(p, "wb") as f:
                f.write(body)
        self.send({"saved": p})

    def get_stamp(self, q, body):
        st = os.stat(PICKED[q["id"]])
        self.send({"stamp": f"{st.st_mtime_ns}-{st.st_size}"})

    def get_picked(self, q, body):
        self.send(to_png(PICKED[q["id"]]), "image/png")

    def post_convert(self, q, body):
        self.send(to_png(io.BytesIO(body)), "image/png")

    def get_mymods(self, q, body):
        self.send({"mods": my_mods()})

    def post_remove(self, q, body):
        if q["id"] not in [m["id"] for m in my_mods()]:
            raise ValueError("that mod is not there any more")
        recycle(os.path.join(mods_dir(), q["id"]))
        self.send({"mods": my_mods()})

    def post_mod(self, q, body):
        n = int.from_bytes(body[:4], "little")
        d, images = json.loads(body[4:4 + n]), body[4 + n:]
        mod_id, files = build_mod(d, images)
        settings(author=d["author"].strip())
        if d.get("to") == "game":
            root = os.path.join(mods_dir(), mod_id)
            if os.path.exists(root):
                if not our_mod(root):
                    raise ValueError(f"{root} is already there and was not made with Livery Studio. Choose another name")
                if not d.get("replace"):
                    return self.send({"exists": root})
                recycle(root)  # so nothing from the old one stays behind
            for rel, data in files.items():
                p = os.path.join(root, *rel.split("/"))
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as f:
                    f.write(data)
            return self.send({"saved": root})
        b = io.BytesIO()
        with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
            for rel, data in files.items():
                z.writestr(f"{mod_id}/{rel}", data)
        self.send(b.getvalue(), "application/zip", X_Name=mod_id)


def has_webview():
    """True if Windows has the WebView2 runtime (Windows 11 always does)."""
    import winreg
    key = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    for root, base in ((winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\"), (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\"), (winreg.HKEY_CURRENT_USER, "Software\\")):
        try:
            with winreg.OpenKey(root, base + key) as k:
                if winreg.QueryValueEx(k, "pv")[0] not in ("", "0.0.0.0"):
                    return True
        except OSError:
            pass
    return False


def main():
    global WINDOW, START_PATH
    ap = argparse.ArgumentParser(description="Preview and map EmergeNYC vehicle textures in 3D.")
    ap.add_argument("--game", help="EmergeNYC folder (found through Steam if left out)")
    ap.add_argument("--browser", action="store_true", help="use the web browser instead of an app window")
    ap.add_argument("--port", type=int, default=0)
    a = ap.parse_args()
    START_PATH = next((p for p in (a.game, settings().get("game"), gamedata.find_game()) if gamedata.is_game(p)), None)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    srv.daemon_threads = True
    url = f"http://127.0.0.1:{srv.server_address[1]}/#t={TOKEN}"
    if a.browser or not has_webview():
        if sys.stdout:
            print(f"Open: {url}\nKeep this running while you work.", flush=True)
        if not a.port:
            webbrowser.open(url)
        srv.serve_forever()
        return
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    import webview
    WINDOW = webview.create_window("EmergeNYC Livery Studio", url, width=1500, height=900, min_size=(1000, 650), background_color="#15181c")
    webview.start(gui="edgechromium", icon=os.path.join(HERE, "web", "icon.ico"))
    os._exit(0)  # pythonnet can deadlock while unloading .NET, which left the program running with no window


if __name__ == "__main__":
    main()
