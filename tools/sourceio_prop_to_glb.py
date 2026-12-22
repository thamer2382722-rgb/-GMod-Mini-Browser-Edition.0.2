#!/usr/bin/env python3
"""
Convert one ordinary Source 1 environment prop to GLB using Blender + SourceIO.

Run with Blender 4.6+:
  blender --background --python tools/sourceio_prop_to_glb.py -- \
    --input-root /path/to/package --output /path/to/output/model.glb

The input MDL must be inside models/props/. This utility is deliberately
limited to environment props; it is not an addon installer or game runtime.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    return parser.parse_args(argv)


def fail(message: str):
    raise SystemExit(f"[Source prop converter] ERROR: {message}")


def find_model(root: Path) -> Path:
    root = root.resolve()
    if not root.is_dir():
        fail(f"Input folder does not exist: {root}")

    candidates = sorted(root.rglob("*.mdl"))
    candidates += sorted(root.rglob("*.MDL"))
    candidates = sorted(set(p.resolve() for p in candidates))

    if len(candidates) != 1:
        fail(f"Expected exactly one .mdl in the package; found {len(candidates)}.")

    mdl = candidates[0]
    try:
        rel = mdl.relative_to(root).as_posix().lower()
    except ValueError:
        fail("The model resolves outside the input package.")

    if not rel.startswith("models/props/"):
        fail("Only models stored under models/props/ are accepted.")

    vvd = mdl.with_suffix(".vvd")
    if not vvd.is_file():
        vvd = mdl.with_suffix(".VVD")
    if not vvd.is_file():
        fail(f"Missing matching vertex data file: {mdl.stem}.vvd")

    vtx_variants = [
        mdl.with_name(mdl.stem + suffix)
        for suffix in (
            ".dx90.vtx", ".dx80.vtx", ".sw.vtx", ".dx11.vtx", ".vtx",
            ".DX90.VTX", ".DX80.VTX", ".SW.VTX", ".DX11.VTX", ".VTX",
        )
    ]
    if not any(p.is_file() for p in vtx_variants):
        fail(f"Missing matching .vtx companion for {mdl.name}.")

    return mdl


def main():
    args = parse_args()
    mdl = find_model(args.input_root)

    import bpy

    if bpy.app.version < (4, 6, 0):
        fail(f"Blender 4.6+ is required; found {bpy.app.version_string}.")

    try:
        bpy.ops.preferences.addon_enable(module="SourceIO")
    except Exception as exc:
        fail(f"Could not enable SourceIO. Install the SourceIO Blender add-on first. {exc}")

    try:
        bpy.ops.preferences.addon_enable(module="io_scene_gltf2")
    except Exception as exc:
        fail(f"Blender's glTF exporter is unavailable: {exc}")

    if not hasattr(bpy.ops, "sourceio") or not hasattr(bpy.ops.sourceio, "mdl"):
        fail("SourceIO's MDL import operator was not registered.")

    # Import the one validated model and ask SourceIO to load animations
    # and materials when they are present and supported by that model.
    result = bpy.ops.sourceio.mdl(
        directory=str(mdl.parent) + "/",
        filepath=str(mdl),
        files=[{"name": mdl.name}],
        discover_resources=True,
        import_animations=True,
        import_include_animations=True,
        import_textures=True,
        import_physics=False,
        load_refpose=True,
        bodygroup_grouping=True,
        bodygroup_vis_switches=True,
        create_flex_drivers=False,
        generate_wrinkle_map_node_group=False,
        rebuild_graph=False,
    )
    if "FINISHED" not in result:
        fail(f"SourceIO did not finish importing {mdl.name}: {result}")

    scene_objects = list(bpy.context.scene.objects)
    if not scene_objects:
        fail("SourceIO completed but created no scene objects.")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    result = bpy.ops.export_scene.gltf(
        filepath=str(args.output.resolve()),
        export_format="GLB",
        export_animations=True,
        export_skins=True,
        export_morph=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    if "FINISHED" not in result or not args.output.is_file():
        fail("GLB export did not produce an output file.")

    armatures = sum(obj.type == "ARMATURE" for obj in scene_objects)
    meshes = sum(obj.type == "MESH" for obj in scene_objects)
    actions = len(bpy.data.actions)
    size = args.output.stat().st_size
    print(
        "[Source prop converter] SUCCESS "
        f"model={mdl.name} meshes={meshes} armatures={armatures} "
        f"actions={actions} bytes={size} output={args.output.resolve()}"
    )
    if actions == 0:
        print("[Source prop converter] NOTE: No animation actions were imported; "
              "this model may be static or its animation data may be unavailable.")


if __name__ == "__main__":
    main()
