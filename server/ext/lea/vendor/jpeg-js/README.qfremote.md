Vendored jpeg-js 0.4.4 decoder only (lib/decoder.js, BSD-3-Clause, see
LICENSE), unmodified, from the npm jpeg-js@0.4.4 tarball. The ext service
has no npm install step in deployment, so the Web readonly frame source
(server/ext/lea/web-readonly-frame.js) requires this copy directly instead
of adding a runtime dependency. Encoder is not vendored (not needed).
