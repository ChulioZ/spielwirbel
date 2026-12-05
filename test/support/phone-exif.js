'use strict';

/*
 * The EXIF a phone photo carries — a maker note and GPS coordinates — for the
 * three re-encoder specs (avatar, cover-encode, session-photo), plus the check
 * that a fixture really carries the GPS block.
 *
 * ONE COPY, BECAUSE THE THREE COPIES WERE ALL WRONG THE SAME WAY. Each spec
 * built its fixture with a `GPS:` key. sharp passes keys through to libvips as
 * `exif-<key>-<tag>`, and libvips names the GPS directory `ifd3`, so up to
 * sharp 0.35.5 the `GPS:` block was dropped without a word: every "strips GPS"
 * assertion ran against an image that had no GPS in it. sharp 0.35.6 started
 * rejecting non-`IFD` keys, which is the only reason anyone noticed. The specs'
 * anti-vacuous checks looked for the maker note alone, so they could not see it.
 */

const PHONE_EXIF = Object.freeze({
  IFD0: { Make: 'TestCam' },
  IFD3: {
    GPSLatitudeRef: 'N', GPSLatitude: '52/1 31/1 0/1',
    GPSLongitudeRef: 'E', GPSLongitude: '13/1 24/1 0/1',
  },
});

// True when an EXIF block (as `sharp().metadata().exif` returns it) holds a
// GPS directory: IFD0 then carries a GPSInfo entry — tag 0x8825, type LONG (4),
// count 1 — in the TIFF header's byte order. Matching the whole 8-byte entry
// rather than the tag alone keeps a stray 0x88 0x25 in pixel-free EXIF from
// passing for one.
function carriesGps(exif) {
  if (!Buffer.isBuffer(exif)) return false;
  const tiff = exif.indexOf('II*\0') >= 0 ? 'LE' : exif.indexOf('MM\0*') >= 0 ? 'BE' : null;
  if (!tiff) return false;
  const entry = Buffer.alloc(8);
  if (tiff === 'LE') { entry.writeUInt16LE(0x8825, 0); entry.writeUInt16LE(4, 2); entry.writeUInt32LE(1, 4); }
  else { entry.writeUInt16BE(0x8825, 0); entry.writeUInt16BE(4, 2); entry.writeUInt32BE(1, 4); }
  return exif.includes(entry);
}

module.exports = { PHONE_EXIF, carriesGps };
