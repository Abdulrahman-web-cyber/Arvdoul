// src/__tests__/sparksShowcase.test.js
import { readFileSync } from 'fs';
import { resolve } from 'path';
import videoConfig from '../shared/videoConfig.cjs';

const {
  SPARK_FORMATS,
  SPARK_FORMAT_LIST,
  normalizeSparkFormat,
  resolveSparkAspectClass,
} = videoConfig;

describe('Sparks Multi-Format Showcase (§13)', () => {
  test('defines 5 distinct creator formats beyond vertical short clips', () => {
    const ids = SPARK_FORMAT_LIST.map((f) => f.id);
    expect(ids).toEqual(['short', 'series', 'tutorial', 'audio_visual', 'showcase']);
    expect(SPARK_FORMATS.tutorial.aspectRatio).toBe('16:9');
    expect(SPARK_FORMATS.audio_visual.aspectRatio).toBe('1:1');
  });

  test('normalizeSparkFormat infers explicit format, chapters -> series, long duration -> showcase, and aliases', () => {
    expect(normalizeSparkFormat('tutorial').id).toBe('tutorial');
    expect(normalizeSparkFormat('reel').id).toBe('short');
    expect(normalizeSparkFormat({ chapters: [{ title: 'Intro', time: 0 }] }).id).toBe('series');
    expect(normalizeSparkFormat({ duration: 240 }).id).toBe('showcase');
    expect(normalizeSparkFormat({ sparkFormat: 'audio_visual' }).id).toBe('audio_visual');
    expect(normalizeSparkFormat({ duration: 30 }).id).toBe('short');
  });

  test('resolveSparkAspectClass maps aspect ratios and dimensions accurately', () => {
    expect(resolveSparkAspectClass({ aspectRatio: '16:9' })).toBe('aspect-video');
    expect(resolveSparkAspectClass({ aspectRatio: '1:1' })).toBe('aspect-square');
    expect(resolveSparkAspectClass({ aspectRatio: '4:5' })).toBe('aspect-[4/5]');
    expect(resolveSparkAspectClass({ aspectRatio: '9:16' })).toBe('aspect-[9/16]');
    expect(resolveSparkAspectClass({ width: 1920, height: 1080 })).toBe('aspect-video');
    expect(resolveSparkAspectClass({ width: 1080, height: 1080 })).toBe('aspect-square');
    expect(resolveSparkAspectClass({ sparkFormat: 'tutorial' })).toBe('aspect-video');
  });

  test('VideosScreen integrates multi-format Sparks Showcase filtering and adaptive aspect tiles', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/screens/VideosScreen.jsx'), 'utf8');
    expect(src).toContain('SPARK_FORMAT_LIST');
    expect(src).toContain('normalizeSparkFormat');
    expect(src).toContain('resolveSparkAspectClass');
    expect(src).toContain('formatFilter');
  });
});
