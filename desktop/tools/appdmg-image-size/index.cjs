// appdmg 0.6 reads its background via sizeOf(path, callback). Remove this
// adapter once appdmg supports image-size's promise-based file API.
const { callbackify } = require("node:util");
const { imageSizeFromFile } = require("image-size-modern/fromFile");

module.exports = callbackify(imageSizeFromFile);
