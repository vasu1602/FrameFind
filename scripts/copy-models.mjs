import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');
const sourceDir = join(projectRoot, 'node_modules', '@vladmandic', 'face-api', 'model');
const targetDir = join(projectRoot, 'public', 'models');

const REQUIRED_PREFIXES = [
  'ssd_mobilenetv1_model',
  'face_landmark_68_model',
  'face_recognition_model',
];

if (!existsSync(sourceDir)) {
  console.error('Could not find @vladmandic/face-api/model. Run npm install first.');
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });

let copied = 0;
for (const entry of readdirSync(sourceDir)) {
  if (REQUIRED_PREFIXES.some((prefix) => entry.startsWith(prefix))) {
    cpSync(join(sourceDir, entry), join(targetDir, entry));
    copied += 1;
  }
}

console.log(`Copied ${copied} face model files to public/models.`);
