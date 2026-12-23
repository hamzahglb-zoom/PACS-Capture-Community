import json, os, re, tempfile
from urllib.parse import urlsplit

def origin(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 300:
        raise ValueError()
    u = urlsplit(value)
    if u.scheme not in ("http","https") or not u.hostname or u.port == 0:
        raise ValueError()
    if u.scheme == "http" and u.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("HTTPS required outside loopback")
    if not re.fullmatch(r"[a-z0-9.-]+|[0-9a-f:]+", u.hostname):
        raise ValueError()
    host = "[" + u.hostname + "]" if ":" in u.hostname else u.hostname
    port = "" if u.port in (None, 80 if u.scheme=="http" else 443) else ":"+str(u.port)
    if value != u.scheme + "://" + host + port:
        raise ValueError()
    return value

def read_sites(root):
    if not (root/"settings.json").exists():
        return {}
    data = json.loads((root/"settings.json").read_text("utf-8-sig"))
    if not isinstance(data,dict) or len(data)>64:
        raise ValueError()
    return {origin(v): origin(s) for v,s in data.items()}

def manage(root, msg):
    try:
        sites = read_sites(root)
        cmd = msg["command"]
        if cmd != "get_sites":
            v = origin(msg.get("viewer"))
            if cmd=="remove_site":
                sites.pop(v,None)
            elif cmd=="save_site":
                sites[v]=origin(msg.get("server"))
            else:
                return {"error":"unknown_site"}
            if sum(bool(s) for s in sites.values())>64:
                raise ValueError()
            root.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=root,delete=False) as f:
                json.dump(sites,f)
            try:
                os.replace(f.name,root/"settings.json")
            finally:
                if os.path.exists(f.name):
                    os.unlink(f.name)
        return {"sites":[{"viewer":v,"server":s} for v,s in sites.items() if s]}
    except (ValueError,OSError,TypeError):
        return {"error":"site_settings_error"}
