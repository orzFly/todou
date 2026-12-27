// node:path for the neko build: neko:path is a port of Node's own module.
import path from "neko:path";

export const {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} = path;
