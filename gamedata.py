"""Reads vehicle models, paint materials and textures from an installed copy of EmergeNYC.

Nothing in the game folder is ever written to. Results are cached per game build.
"""
import hashlib, io, json, mmap, os, re, shutil, struct, sys, threading, types

import numpy as np

# UnityPy loads the FMOD sound library for audio clips. This tool never touches audio, and FMOD is not
# free software, so give UnityPy empty stand-ins instead of shipping it.
for _name in ("fmod_toolkit", "pyfmodex"):
    _stub = types.ModuleType(_name)
    _stub.__getattr__ = lambda attr: None
    sys.modules.setdefault(_name, _stub)

import UnityPy
import UnityPy.config as ucfg
from PIL import Image
from UnityPy.files import SerializedFile
from UnityPy.helpers.MeshHelper import MeshHandler
from UnityPy.streams import EndianBinaryReader

ucfg.FALLBACK_UNITY_VERSION = "6000.6.0f1"
APP_ID = "461430"
# The departments on the Montgomery map, by the code their vehicle names start with.
TOWNS = dict(MTG="Montgomery", MEL="Melrose", AME="Americana", RID="Ridgefield", GUL="Gull Harbor", TAN="Tannersville")
FORMAT = 10  # bump when the cached layout changes
VEHICLE_TAG = b"VehiclePermission"  # the component only drivable vehicles have
COLOR_TEX = ("_DiffuseMap", "_BaseMap", "_MainTex", "_BaseColorMap", "_Albedo")
COLOR_PROP = ("_DiffuseColor", "_BaseColor", "_Color")
LOD = re.compile(r"LOD[_ ]?([1-9])", re.I)
NOT_BODY = re.compile(r"interior|tyre|tire|wheel|rim\b|light|lamp|seat|belt|fabric|canvas|hose|misc|equip|steering|upholst|grain|console|plate|black|chrome|tank|helmet|jacket|chief$|generator|trim|aerial|alumin|metal|scratch|stretcher|^diff_", re.I)
GLASS = re.compile(r"glass|window|windscreen", re.I)


def find_game():
    """Return the game folder from Steam's own library list, or None."""
    roots = []
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as k:
            roots.append(winreg.QueryValueEx(k, "SteamPath")[0])
    except OSError:
        pass
    libs = list(roots)
    for r in roots:
        try:
            with open(os.path.join(r, "steamapps", "libraryfolders.vdf"), encoding="utf-8") as f:
                libs += [p.replace("\\\\", "\\") for p in re.findall(r'"path"\s+"([^"]+)"', f.read())]
        except OSError:
            pass
    for lib in libs:
        p = os.path.join(lib, "steamapps", "common", "EmergeNYC")
        if is_game(p):
            return os.path.normpath(p)
    return None


def is_game(path):
    return bool(path) and os.path.isfile(os.path.join(path, "EMERGENYC_Data", "resources.assets"))


def quat_matrix(x, y, z, w):
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


class Game:
    def __init__(self, path, cache_root, rigs):
        self.data = os.path.join(path, "EMERGENYC_Data")
        self.path, self.rigs = path, rigs
        st = os.stat(os.path.join(self.data, "resources.assets"))
        self.cache = os.path.join(cache_root, f"{st.st_size:x}-{int(st.st_mtime):x}-{FORMAT}")
        os.makedirs(self.cache, exist_ok=True)
        for e in os.scandir(cache_root):  # left over from older game versions
            if e.is_dir() and re.fullmatch(r"[0-9a-f]+-[0-9a-f]+-\d+", e.name) and e.name != os.path.basename(self.cache):
                shutil.rmtree(e.path, ignore_errors=True)
        self.lock = threading.RLock()
        self.env = UnityPy.Environment()
        self.env.path = self.data
        self.files, self.meshes, self.mats, self._roots = {}, {}, {}, None

    # ---- files -------------------------------------------------------------
    def file(self, name):
        name = os.path.basename(name)
        if name not in self.files:
            p = os.path.join(self.data, name)
            if not os.path.isfile(p):  # Unity's built-in cubes, planes and materials
                p = os.path.join(self.data, "Resources", name)
            fh = open(p, "rb")
            mm = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
            sf = SerializedFile(EndianBinaryReader(memoryview(mm)), self.env, name=name)
            self.files[name] = self.env.files[name] = sf
        return self.files[name]

    @property
    def main(self):
        return self.file("resources.assets")

    def ext(self, sf, file_id):
        return sf if file_id == 0 else self.file(sf.externals[file_id - 1].path)

    # ---- raw object parsing (fast path: there are two million objects) -----
    @staticmethod
    def _go(raw):
        n = struct.unpack_from("<i", raw)[0]
        comps = [struct.unpack_from("<iq", raw, 4 + 12 * i)[1] for i in range(n)]
        p = 8 + 12 * n
        size = struct.unpack_from("<i", raw, p)[0]
        name = raw[p + 4:p + 4 + size].decode("utf8", "replace")
        end = p + 4 + size
        end += -end % 4
        return name, comps, bool(raw[end + 2])

    @staticmethod
    def _tr(raw):
        go = struct.unpack_from("<iq", raw)[1]
        v = struct.unpack_from("<10f", raw, 12)
        n = struct.unpack_from("<i", raw, 52)[0]
        kids = [struct.unpack_from("<iq", raw, 56 + 12 * i)[1] for i in range(n)]
        m = np.eye(4)
        m[:3, :3] = quat_matrix(*v[:4]) * np.array(v[7:10])
        m[:3, 3] = v[4:7]
        return go, kids, struct.unpack_from("<iq", raw, 56 + 12 * n)[1], m

    def _raw(self, pid):
        return bytes(self.main.objects[pid].get_raw_data())

    def _tagged(self):
        """Object ids of everything carrying the game's own vehicle component."""
        scripts = self.file("globalgamemanagers.assets")
        want = set()
        for pid, o in scripts.objects.items():
            if o.type.name == "MonoScript":
                raw = bytes(o.get_raw_data())
                if raw[4:4 + struct.unpack_from("<i", raw)[0]] == VEHICLE_TAG:
                    want.add(pid)
        for o in self.main.objects.values():
            if o.type.name == "MonoBehaviour":
                raw = bytes(o.get_raw_data()[:28])
                if struct.unpack_from("<iq", raw, 16)[1] in want:
                    yield struct.unpack_from("<iq", raw)[1]

    def roots(self):
        """{vehicle name: transform id}. Scans once per game build."""
        with self.lock:
            if self._roots is None:
                f = os.path.join(self.cache, "roots.json")
                if os.path.isfile(f):
                    with open(f, encoding="utf-8") as fh:
                        self._roots = json.load(fh)
                else:
                    out = {}
                    for go in self._tagged():
                        name, comps, _ = self._go(self._raw(go))
                        if comps and self._tr(self._raw(comps[0]))[2] == 0:
                            out.setdefault(name.strip(), comps[0])  # the game trims names as well
                    self._roots = out
                    self._save("roots.json", json.dumps(out).encode())
            return self._roots

    def group(self, name):
        """The heading a vehicle is listed under."""
        code = re.match(r"([A-Z]{3}) ", name)
        town = f"Towns/{TOWNS.get(code[1], code[1])}" if code else "Other vehicles"
        return self.rigs.get(name) or town

    def _save(self, name, data):
        p = os.path.join(self.cache, name)
        with open(p + ".tmp", "wb") as f:
            f.write(data)
        os.replace(p + ".tmp", p)

    # ---- materials and textures -------------------------------------------
    def material(self, file_id, pid):
        sf = self.ext(self.main, file_id)
        key = (sf.name, pid)
        if key not in self.mats:
            m = sf.objects[pid].read()
            sp = m.m_SavedProperties
            tex = {}
            for k, v in sp.m_TexEnvs:
                t = v.m_Texture
                tex[str(k)] = (os.path.basename(self.ext(sf, t.file_id).name), t.path_id) if t.path_id else None
            colors = {str(k): [c.r, c.g, c.b, c.a] for k, c in sp.m_Colors}
            floats = {str(k): v for k, v in sp.m_Floats}
            prop = next((p for p in COLOR_TEX if tex.get(p)), None)
            col = next((colors[p] for p in COLOR_PROP if p in colors), [1, 1, 1, 1])
            rec = dict(name=m.m_Name, carPaint="_DiffuseMap" in tex, color=col, tex=None,
                       glass=bool(GLASS.search(m.m_Name)) or floats.get("_Surface") == 1)
            if rec["carPaint"]:  # car paint: the see-through parts of the texture show this paint colour in the game
                rec["paint"] = colors.get("_BaseColor", [1, 1, 1, 1])
            if prop:
                tf, tp = tex[prop]
                t = self.file(tf).objects[tp].read()
                rec["tex"] = dict(file=tf, id=str(tp), name=t.m_Name, w=t.m_Width, h=t.m_Height, prop=prop)
            self.mats[key] = rec
        return self.mats[key]

    def texture_png(self, file, pid, limit=0):
        if not re.fullmatch(r"[\w .\-]+", file):
            raise ValueError("bad texture file")
        name = f"tex-{file}-{int(pid)}-{int(limit)}.png"
        p = os.path.join(self.cache, name)
        if not os.path.isfile(p):
            with self.lock:
                im = self.file(file).objects[int(pid)].read().image.convert("RGBA")
            if limit and max(im.size) > limit:
                im.thumbnail((limit, limit), Image.LANCZOS)
            b = io.BytesIO()
            im.save(b, "PNG", compress_level=3)
            self._save(name, b.getvalue())
        with open(p, "rb") as f:
            return f.read()

    # ---- geometry ----------------------------------------------------------
    def mesh(self, file_id, pid):
        sf = self.ext(self.main, file_id)
        key = (sf.name, pid)
        if key not in self.meshes:
            h = MeshHandler(sf.objects[pid].read())
            h.process()
            v = np.asarray(h.m_Vertices or [], dtype=np.float64).reshape(-1, 3)  # some models in the game are empty
            n = np.asarray(h.m_Normals, dtype=np.float64).reshape(len(v), -1)[:, :3] if h.m_Normals else None
            uv = np.asarray(h.m_UV0, dtype=np.float32).reshape(len(v), -1)[:, :2] if h.m_UV0 else np.zeros((len(v), 2), np.float32)
            subs = [np.asarray(t, dtype=np.uint32).reshape(-1, 3) for t in h.get_triangles()] if len(v) else []
            self.meshes[key] = (v, n, uv, subs)
        return self.meshes[key]

    def vehicle(self, name):
        """Return (header dict, binary blob). Blob: float32 position, normal, uv, then uint32 indices."""
        stem = "veh-" + hashlib.sha1(name.encode()).hexdigest()[:16]
        jf, bf = (os.path.join(self.cache, stem + e) for e in (".json", ".bin"))
        if os.path.isfile(jf) and os.path.isfile(bf):
            return json.load(open(jf, encoding="utf-8")), open(bf, "rb").read()
        with self.lock:
            return self._build(name, stem)

    def _build(self, name, stem):
        objs = self.main.objects
        root = self.roots()[name]
        mats, mat_index, parts, skipped = [], {}, [], []
        P, N, U, I = [], [], [], []
        nv = ni = 0
        stack = [(root, np.eye(4), "", True, True)]
        while stack:
            tid, parent, path, active, is_root = stack.pop()
            go, kids, _, local = self._tr(self._raw(tid))
            gname, comps, on = self._go(self._raw(go))
            world = np.eye(4) if is_root else parent @ local
            active = active and (on or is_root)
            here = gname if is_root else path + "/" + gname
            stack += [(k, world, here, active, False) for k in kids]
            if LOD.search(gname):
                continue
            mesh_ref = rend = None
            for c in comps:
                o = objs.get(c)
                kind = o.type.name if o else ""
                if kind == "MeshFilter":
                    mesh_ref = struct.unpack_from("<iq", self._raw(c), 12)
                elif kind in ("MeshRenderer", "SkinnedMeshRenderer"):
                    rend = o.read()
                    if kind[0] == "S":
                        mesh_ref = (rend.m_Mesh.file_id, rend.m_Mesh.path_id)
            if rend is None or not mesh_ref or mesh_ref[1] == 0:
                continue
            shown = active and bool(rend.m_Enabled)
            try:
                v, n, uv, subs = self.mesh(*mesh_ref)
            except Exception as e:  # one odd mesh must not lose the whole vehicle
                skipped.append(f"{here}: {e!r}"[:200])
                continue
            if not len(v):
                continue
            rot = world[:3, :3]
            wv = v @ rot.T + world[:3, 3]
            flip = np.linalg.det(rot) < 0
            if n is None:
                wn = np.zeros_like(wv)
            else:
                wn = n @ np.linalg.pinv(rot)
                wn /= np.maximum(np.linalg.norm(wn, axis=1, keepdims=True), 1e-9)
            wv[:, 0] *= -1  # Unity is left-handed, WebGL is right-handed
            wn[:, 0] *= -1
            used = False
            for si, tri in enumerate(subs):
                if si >= len(rend.m_Materials) or not len(tri):
                    continue
                mp = rend.m_Materials[si]
                if mp.path_id == 0:
                    continue
                try:
                    rec = self.material(mp.file_id, mp.path_id)
                except Exception as e:
                    skipped.append(f"{here} material: {e!r}"[:200])
                    continue
                mk = (mp.file_id, mp.path_id)
                if mk not in mat_index:
                    mat_index[mk] = len(mats)
                    mats.append(dict(rec, area=0.0, tris=0))
                mi = mat_index[mk]
                a, b, c = (wv[tri[:, k]] for k in range(3))
                area = float(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2)
                if shown:
                    mats[mi]["area"] += area
                mats[mi]["tris"] += len(tri)
                t = tri if flip else tri[:, ::-1]
                I.append((t + nv).astype(np.uint32))
                parts.append(dict(name=gname, path=here[len(name) + 1:], mat=mi, start=ni, count=int(tri.size), hidden=not shown))
                ni += int(tri.size)
                used = True
            if used:
                P.append(wv.astype(np.float32)); N.append(wn.astype(np.float32)); U.append(uv)
                nv += len(wv)
        if not parts:
            raise RuntimeError("no readable geometry")
        # Paint first: real car-paint shaders, then whatever covers the most surface.
        def rank(i):
            m = mats[i]
            big = bool(m["tex"]) and m["tex"]["w"] >= 1024
            # Several vehicles still carry an older body that is switched off: never offer that one first.
            other = bool(NOT_BODY.search(m["name"] + " " + (m["tex"]["name"] if m["tex"] else ""))) and not m["carPaint"]
            return (not big, m["area"] < 1, other, m["glass"], -m["area"] * (4 if m["carPaint"] else 1))
        order = sorted(range(len(mats)), key=rank)
        head = dict(name=name, vertices=nv, indices=ni, materials=mats, parts=parts,
                    order=order, skipped=skipped)
        blob = b"".join(x.tobytes() for x in (np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(I)))
        self.meshes.clear()
        self._save(stem + ".bin", blob)
        self._save(stem + ".json", json.dumps(head).encode())
        self._prune()
        return head, blob

    def _prune(self, limit=600 << 20):
        """Keep the cache small: drop the least recently built files first."""
        fs = [e for e in os.scandir(self.cache) if e.name.startswith(("veh-", "tex-"))]
        total = sum(e.stat().st_size for e in fs)
        for e in sorted(fs, key=lambda e: e.stat().st_mtime):
            if total <= limit:
                break
            total -= e.stat().st_size
            try:
                os.remove(e.path)
            except OSError:
                pass
