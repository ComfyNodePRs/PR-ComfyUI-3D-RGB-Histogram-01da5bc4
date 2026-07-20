import os
import glob
import numpy as np
import torch
from PIL import Image
import folder_paths


def _cleanup_stale_temp_files():
    """Remove leftover preview files from previous sessions.

    Each node instance overwrites its own file on every run (filename is
    keyed by its unique_id), so files never accumulate *during* a session.
    But if a node is deleted from a workflow, or ComfyUI is restarted,
    nothing else ever removes its last preview file. Since these files are
    only ever read immediately after this node executes (the JS side never
    reads them on its own), it's always safe to wipe any leftovers here,
    once, when this module is imported (i.e. on ComfyUI startup).
    """
    try:
        temp_dir = folder_paths.get_temp_directory()
        pattern = os.path.join(temp_dir, "rgb_histogram_3d_temp_*.png")
        for stale_file in glob.glob(pattern):
            try:
                os.remove(stale_file)
            except OSError:
                pass  # file in use or already gone; not worth failing startup over
    except Exception:
        pass  # never let a cleanup failure prevent the node from loading


_cleanup_stale_temp_files()


class RGBHistogram3DNode:
    def __init__(self):
        pass

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "bins": ("INT", {"default": 24, "min": 6, "max": 128, "step": 1}),
                "point_size": ("INT", {"default": 14, "min": 4, "max": 34, "step": 1}),
                "cube_scale": ("INT", {"default": 78, "min": 40, "max": 130, "step": 1}),
                "brightness": ("INT", {"default": 100, "min": 30, "max": 150, "step": 1}),
                "color_mode": (["RGB", "Density"], {"default": "RGB"}),
                "auto_rotate": ("BOOLEAN", {"default": False}),
                "show_axes": ("BOOLEAN", {"default": True}),
                "show_box": ("BOOLEAN", {"default": True}),
                "show_floor": ("BOOLEAN", {"default": True}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "render_histogram"
    CATEGORY = "image/analysis"

    def render_histogram(self, image, bins, point_size, cube_scale, brightness, color_mode, auto_rotate, show_axes, show_box, show_floor, unique_id=None):
        # ComfyUI passes the image as a torch.Tensor in the format [B, H, W, C].
        # We take the first image from the batch; if a batch with more than
        # one image was connected, only the first is visualized.
        if image.shape[0] == 0:
            raise ValueError("RGBHistogram3DNode received an empty image batch")

        img_tensor = image[0].clamp(0, 1)
        img_np = (img_tensor.cpu().numpy() * 255).round().astype(np.uint8)
        img = Image.fromarray(img_np)

        # Save a temporary file so the JS side can retrieve it

        temp_dir = folder_paths.get_temp_directory()
        filename = f"rgb_histogram_3d_temp_{unique_id or 'default'}.png"
        filepath = os.path.join(temp_dir, filename)

        try:
            img.save(filepath, format="PNG")
        except OSError as e:
            raise RuntimeError(
                f"RGBHistogram3DNode: failed to write preview file to {filepath}: {e}"
            ) from e

        # Use a custom key, 'histogram_data', so ComfyUI does not render the default 2D preview

        return {"ui": {"histogram_data": [{"filename": filename, "type": "temp"}]}}
