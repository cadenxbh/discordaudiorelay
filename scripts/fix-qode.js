// qode, the program that runs the app, ends with a damaged heap on Windows when its own path has an
// unlucky length (about 1 in 16): it reserves one byte too few for it (`new char[path.length()]`, then
// strcpy, in getExecutableDir of nodegui/qodejs, qode/helpers/qode_helper.cc). Nothing is logged, as it
// happens before the app's code runs. This gives it a buffer that always fits: Windows cuts the path at 260.
// Runs after `npm install`, for running from source; scripts/package.js uses it for the download.
const fs = require('node:fs');

/** Loading the length to reserve, then: the call of new, and the string's data and capacity. */
const BEFORE = '488b4c2438', AFTER = 'b900040000'; // mov rcx, [rsp+38h] -> mov ecx, 1024
const NEXT = /^e8.{8}4889c3488b7c24284c8b642440/;

/** Corrects the program's bytes in place; false if they are corrected already. Throws if it is not found. */
function fixQode(bytes) {
  const find = (code) => {
    const found = [];
    for (let i = bytes.indexOf(code, 0, 'hex'); i >= 0; i = bytes.indexOf(code, i + 1, 'hex')) {
      if (NEXT.test(bytes.toString('hex', i + 5, i + 23))) found.push(i);
    }
    return found;
  };
  const at = find(BEFORE);
  if (!at.length && find(AFTER).length === 1) return false;
  if (at.length !== 1) throw new Error('qode is not the version this was made for: see whether it still needs scripts/fix-qode.js');
  bytes.write(AFTER, at[0], 'hex');
  return true;
}

module.exports = { fixQode };

if (require.main === module && process.platform === 'win32' && process.arch === 'x64') {
  try {
    const { qodePath } = require('@nodegui/qode');
    const bytes = fs.readFileSync(qodePath);
    if (fixQode(bytes)) {
      fs.writeFileSync(`${qodePath}.new`, bytes);
      fs.renameSync(`${qodePath}.new`, qodePath);
    }
  } catch (e) { // (in use, for example)
    console.warn(`qode was not corrected, so the app may close at once in some folders: ${e.message}`);
  }
}
