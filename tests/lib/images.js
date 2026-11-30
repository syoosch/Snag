'use strict';

const {deflateSync} = require('node:zlib');

// Real, decodable PNGs with known pixel dimensions and distinct bytes for each rendition.
function png(width,height,color=90,comment='') {
    function chunk(tag,data) {
        const bytes=Buffer.concat([Buffer.from(tag),data]), out=Buffer.alloc(bytes.length+8);
        out.writeUInt32BE(data.length); bytes.copy(out,4);
        let crc=0xffffffff;
        for (const byte of bytes) {
            crc ^= byte;
            for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1) ? 0xedb88320 : 0);
        }
        out.writeUInt32BE((crc^0xffffffff)>>>0,out.length-4);
        return out;
    }
    const header=Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height,4); header[8]=8;
    const pixels=Buffer.alloc((width+1)*height,color);
    for (let i=0;i<height;i++) pixels[i*(width+1)]=0;
    const text=comment ? [chunk('tEXt',Buffer.from('Comment\0'+comment))] : [];
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),...text,chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
module.exports={png};
