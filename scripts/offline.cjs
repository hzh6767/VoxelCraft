'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, 'src', file), 'utf8').replace(/\r\n/g, '\n');

function build() {
  // Inline only local assets, in the same order as the desktop renderer.
  const html = read('index.html')
    .replace('<link rel="icon" href="icon.svg">', () =>
      '<link rel="icon" href="data:image/svg+xml;base64,' + Buffer.from(read('icon.svg')).toString('base64') + '">')
    .replace(/<link rel="stylesheet" href="([\w.-]+\.css)">/g, (_, file) => {
      const css = read(file);
      if (/<\/style/i.test(css)) throw new Error('Invalid embedded style in ' + file);
      return '<style>\n' + css + '</style>';
    })
    .replace(/<script src="((?:lib\/)?[\w.-]+\.js)"><\/script>/g, (_, file) => {
      const js = read(file);
      if (/<\/script/i.test(js)) throw new Error('Invalid embedded script in ' + file);
      const license = file === 'lib/three.min.js' ? '/*\n' + read('lib/THREE-LICENSE.txt') + '*/\n' : '';
      return '<script>\n' + license + js + '\n</script>';
    });
  if (/<script\s+src=|<link rel="stylesheet"/i.test(html)) throw new Error('Unbundled resource');
  return html.replace('<head>', '<head>\n<!-- VoxelCraft ' + version + ' · offline edition -->');
}

if (require.main === module) {
  const dest = path.join(root, 'dist', 'VoxelCraft-' + version + '.html');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, build(), 'utf8');
  console.log(path.relative(root, dest));
}

module.exports = { build };
