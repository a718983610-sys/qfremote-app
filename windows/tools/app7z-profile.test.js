'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {checkApp7zListing: check} = require('./app7z-profile.js');
const header = (m='LZMA2:20 BCJ', s='-', t='7z') => ['7-Zip','--','Path = app.7z','Type = '+t,'Method = '+m,'Solid = '+s,'Blocks = 2','','----------','Path = sample.txt','Method = LZMA2:20 BCJ',''].join('\n');
for (const [name,status,out,want] of [
 ['archive profile',0,header(),true], ['normal reversed order',0,header('BCJ LZMA2:20'),true], ['CRLF',0,header().replaceAll('\n','\r\n'),true],
 ['BCJ2 not BCJ',0,header('LZMA2:20 BCJ2'),false], ['wrong dictionary',0,header('LZMA2:24 BCJ'),false],
 ['not exact dictionary token',0,header('LZMA2:200 BCJ'),false], ['solid',0,header('BCJ LZMA2:20','+'),false],
 ['unexpected method',0,header('BCJ LZMA2:20 Copy'),false], ['repeated method',0,header('BCJ BCJ LZMA2:20'),false],
 ['nonzero listing',2,header(),false], ['warning exit code',1,header(),false], ['no exit status',null,header(),false],
 ['wrong archive type',0,header('BCJ LZMA2:20','-','zip'),false], ['no header output',0,'',false],
 ['duplicate archive fields',0,header().replace('Solid = -','Method = BCJ LZMA2:20\nSolid = -'),false],
 ['member cannot fill archive method',0,header().replace('Method = LZMA2:20 BCJ\nSolid','Solid'),false],
 ['boundary missing',0,header().replace('----------',''),false], ['null stdout',0,null,false],
]) test(name,()=>assert.equal(check(status,out).ok,want));
