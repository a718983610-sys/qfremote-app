'use strict';
// Tokyo isolated witness constants. All loopback high ports; production
// 8443/8448 etc. are never configured. Secrets generated on Tokyo, 0600,
// never leave the host; evidence is desensitized counts only.
const R='/tmp/qfr-web-archive-witness';
const APP=R+'/app/qfremote-web';
const P={mc:29443,agent:29444,register:29445,native:29446,ext:8448,shim:29450,proxy:29460,bridgeTcp:29099};
module.exports={R,APP,P,ORIGIN:'https://127.0.0.1:'+P.proxy};
module.exports.NODE='/opt/node-v24.22.1/bin/node';
