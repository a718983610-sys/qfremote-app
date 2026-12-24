"""Render a complete QFR continuous-tile repaint recipe to an RGB image.

This adapter never reads the remote computer itself. Feed it a frame from
the authorized NDJSON stream. Pillow is an optional client-side dependency.
A structural 'complete' marker is not sufficient: every tile must decode,
match its advertised hash/dimensions and cover the target display.
"""
import base64
import hashlib
import io
from PIL import Image

MAX_PIXELS = 16_777_216
MAX_BYTES = 16 * 1024 * 1024

def compose_frame(frame):
    if not isinstance(frame, dict) or frame.get("complete") is not True or frame.get("current") is False:
        raise ValueError("not a current complete frame")
    width, height = frame.get("width"), frame.get("height")
    if type(width) is not int or type(height) is not int or min(width,height)<=0 or width*height>MAX_PIXELS:
        raise ValueError("bad screen dimensions")
    rects=frame.get("rects")
    if not isinstance(rects,list) or not 1<=len(rects)<=512:
        raise ValueError("bad rectangle count")
    image=Image.new("RGB",(width,height))
    covered=Image.new("1",(width,height))
    total=0
    for rect in rects:
        try:
            x,y,w,h=(rect[k] for k in ("x","y","w","h"))
            if any(type(k) is not int for k in (x,y,w,h)) or min(x,y)<0 or min(w,h)<=0 or x+w>width or y+h>height:
                raise ValueError("rectangle outside screen")
            encoded=rect["jpegBase64"]
            if not isinstance(encoded,str) or len(encoded)>MAX_BYTES*4//3+4:
                raise ValueError("encoded tile too large")
            raw=base64.b64decode(encoded,validate=True)
            total+=len(raw)
            if total>MAX_BYTES or hashlib.sha256(raw).hexdigest()!=rect["sha256"]:
                raise ValueError("tile integrity/budget")
            with Image.open(io.BytesIO(raw)) as tile:
                if tile.format!="JPEG" or tile.size!=(w,h):
                    raise ValueError("encoded dimensions mismatch")
                tile.load()
                image.paste(tile.convert("RGB"),(x,y))
            covered.paste(1,(x,y,x+w,y+h))
        except (KeyError,TypeError,OSError,ValueError) as exc:
            raise ValueError("invalid tile: "+str(exc)) from exc
    if covered.getextrema()!=(1,1):
        raise ValueError("incomplete screen coverage")
    return image
