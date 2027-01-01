# Unpack an image from Docker Hub into a directory: pull.py repo tag dest
import json, sys, subprocess, urllib.request, tarfile, os
repo, tag, dest = sys.argv[1:4]
get = lambda u, h={}: urllib.request.urlopen(urllib.request.Request(u, headers=h), timeout=600)
tok = json.load(get(f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull"))["token"]
H = {"Authorization": "Bearer " + tok, "Accept": "application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json"}
base = f"https://registry-1.docker.io/v2/{repo}"
m = json.load(get(f"{base}/manifests/{tag}", H))
if "manifests" in m:
    d = next(x["digest"] for x in m["manifests"] if x["platform"]["architecture"] == "amd64" and x["platform"]["os"] == "linux")
    m = json.load(get(f"{base}/manifests/{d}", H))
for i, l in enumerate(m["layers"]):
    print(i, l["size"], flush=True)
    p = f"{dest}/../layer{i}"
    subprocess.run(["curl", "-sSfL", "--retry", "4", "-H", "Authorization: Bearer " + tok, "-o", p, f"{base}/blobs/{l['digest']}"], check=True)
    subprocess.run(["tar", "xf", p, "-C", dest], check=False)
    os.remove(p)
