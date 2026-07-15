from .rgb_histogram_3d import RGBHistogram3DNode

NODE_CLASS_MAPPINGS = {"RGBHistogram3DNode": RGBHistogram3DNode}
NODE_DISPLAY_NAME_MAPPINGS = {"RGBHistogram3DNode": "3D RGB Histogram Viewer"}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
