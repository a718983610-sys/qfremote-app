import base64, hashlib, io, unittest
from PIL import Image
from ai_tile_compositor import compose_frame

def rect(x,y,w,h,color):
    buf=io.BytesIO()
    Image.new("RGB",(w,h),color).save(buf,format="JPEG",quality=100,subsampling=0)
    raw=buf.getvalue()
    return dict(x=x,y=y,w=w,h=h,sha256=hashlib.sha256(raw).hexdigest(),jpegBase64=base64.b64encode(raw).decode())

class CompositorTests(unittest.TestCase):
    def test_delta_paints_over_base_and_preserves_other_pixels(self):
        frame=dict(seq=1,complete=True,width=100,height=100,rects=[rect(0,0,100,100,"red"),rect(10,10,20,20,"blue")])
        image=compose_frame(frame)
        self.assertGreater(image.getpixel((0,0))[0],240)
        self.assertGreater(image.getpixel((15,15))[2],240)
    def test_narrow_and_bad_hash_rejected(self):
        frame=dict(seq=1,complete=True,width=100,height=100,rects=[rect(0,0,100,32,"red")])
        with self.assertRaises(ValueError): compose_frame(frame)
        frame["rects"]=[rect(0,0,100,100,"red")]
        frame["rects"][0]["sha256"]="bad"
        with self.assertRaises(ValueError): compose_frame(frame)
    def test_out_of_bounds_and_encoded_size_rejected(self):
        r=rect(0,0,100,100,"red")
        frame=dict(seq=1,complete=True,width=100,height=100,rects=[dict(r,x=1)])
        with self.assertRaises(ValueError): compose_frame(frame)
        frame["rects"]=[dict(r,w=99)]
        with self.assertRaises(ValueError): compose_frame(frame)
if __name__=="__main__": unittest.main()
