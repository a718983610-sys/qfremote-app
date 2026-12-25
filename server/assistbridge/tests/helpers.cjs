'use strict';

const jpeg = require('jpeg-js');

function rgba(width, height, color) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
        data[i * 4] = color[0];
        data[i * 4 + 1] = color[1];
        data[i * 4 + 2] = color[2];
        data[i * 4 + 3] = 255;
    }
    return data;
}

function solidJpeg(width, height, color, quality = 92) {
    return Buffer.from(jpeg.encode({ width, height, data: rgba(width, height, color) }, quality).data);
}

const realCodec = {
    decode: (bytes) => jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true }),
    encode: (frame, quality) => jpeg.encode(frame, quality),
};

function pixel(frame, x, y) {
    const decoded = jpeg.decode(frame.jpeg, { useTArray: true, formatAsRGBA: true });
    const offset = (y * decoded.width + x) * 4;
    return [decoded.data[offset], decoded.data[offset + 1], decoded.data[offset + 2]];
}

function near(actual, expected, tolerance = 30) {
    if (actual.length !== expected.length) return false;
    return actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance);
}

module.exports = { rgba, solidJpeg, realCodec, pixel, near };
