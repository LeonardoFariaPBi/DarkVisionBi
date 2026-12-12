import { readFileSync } from 'fs';
const s = readFileSync('node_modules/apache-arrow/enum.mjs', 'utf8');
const i = s.indexOf('Type[Type["Bool"]');
console.log(s.slice(i, i + 1000));