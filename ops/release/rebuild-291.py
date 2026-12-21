"""Offline reconstruction of the deployed Job 291 pair from source and sealed release inputs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
LOCK = Path(__file__).with_name("job291.json")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def source(name):
    if name == "ops/release/job291-handler.js":
        return LOCK.with_name("job291-handler.js").read_bytes()
    path = ROOT / name
    check(path.resolve().is_relative_to(ROOT) and path.is_file(), "Missing source " + name)
    return path.read_bytes().replace(b"\r\n", b"\n") if path.suffix in (
        ".html", ".css", ".csv", ".js", ".json", ".txt", ".svg", ".mjs") else path.read_bytes()


def generated():
    # Reuse the production route composer rather than committing generated HTML.
    script = """
    import {readPageLayout,compatibilityRedirectHtml} from './ops/frontend/page-layout.mjs';
    import {withClassicSeo,siteOrigin,publicPages} from './ops/frontend/seo.mjs';
    import fs from 'node:fs';
    const files={};
    for(const [url,target] of Object.entries(readPageLayout().compatibilityRedirects))
      files[url.slice(1)]=compatibilityRedirectHtml(target);
    for(const file of ['my-trips.html','saved-trips.html','results.html'])
      files[file]=withClassicSeo(fs.readFileSync('frontend/pages/'+file,'utf8').replaceAll('\\r\\n','\\n'),'/'+file);
    files['robots.txt']='User-agent: *\\nAllow: /\\n\\nSitemap: '+siteOrigin+'/sitemap.xml\\n';
    files['sitemap.xml']=['<?xml version="1.0" encoding="UTF-8"?>','<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...[...publicPages.keys()].map(route=>'  <url><loc>'+siteOrigin+route+'</loc></url>'),'</urlset>',''].join('\\n');
    console.log(JSON.stringify(files));
    """
    result = subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT)
    return {k: v.encode() for k, v in json.loads(result).items()}


def run():
    global ROOT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--reference-tree", type=Path, help="CI export of the immutable source revision")
    args = parser.parse_args()
    if args.reference_tree:
        check(not args.inputs and not args.out, "Reference export is verification only")
        ROOT = args.reference_tree.resolve()
    lock = json.loads(LOCK.read_text())
    for name, expected in lock["source"].items():
        check(sha(source(name)) == expected, "Source drift " + name)
    generated_files = generated()
    for name, expected in lock["generated"].items():
        check(sha(generated_files[name]) == expected, "Generated page drift " + name)
    print("Verified source and generated files", len(lock["source"]), len(lock["generated"]))
    if not args.inputs and not args.out:
        return
    check(args.inputs and args.out, "Provide both --inputs and --out")
    check(sha(args.inputs.read_bytes()) == lock["inputs"], "Invalid private inputs")
    os.umask(0o077)
    args.out.mkdir(parents=True, exist_ok=False)
    with zipfile.ZipFile(args.inputs) as archive:
        for package in ["job291", "lambda"]:
            target = args.out / (package + ".zip")
            rows = json.loads(archive.read(package + ".json"))
            with zipfile.ZipFile(target, "x") as output:
                for name, stamp, mode, kind, origin, crlf, expected in rows:
                    if origin == "@generated":
                        data = generated_files[name]
                    elif origin == "@input":
                        data = archive.read(package + "/" + name)
                    else:
                        check(origin in lock["source"], "Source outside baseline")
                        data = source(origin)
                    if crlf:
                        data = data.replace(b"\n", b"\r\n")
                    check(sha(data) == expected, "Payload drift " + name)
                    info = zipfile.ZipInfo(name, tuple(stamp))
                    info.create_system = 3
                    info.external_attr = mode
                    output.writestr(info, data, compress_type=kind)
            actual = sha(target.read_bytes())
            check(actual == lock[package], "ZIP metadata or compression drift " + package)
            print(package, len(rows), actual)


if __name__ == "__main__":
    run()
