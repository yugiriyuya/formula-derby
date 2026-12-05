import type { CourseTrack } from '../course/CourseTrack';
import { buildKyotoVenue, kyotoLayout, KYOTO_COURSE_ID, type KyotoLayout } from './kyoto';
import { buildInterlagosVenue, INTERLAGOS_COURSE_ID, interlagosLayout } from './interlagos';
import { buildKawasakiVenue, KAWASAKI_COURSE_ID, kawasakiLayout } from './kawasaki';
import type { Venue, VenueLayout } from './venue';

import { buildMonacoVenue, MONACO_COURSE_ID, monacoLayout } from './monaco';
import { buildSpaVenue, SPA_COURSE_ID, spaLayout } from './spa';
import { buildTokyoVenue, TOKYO_COURSE_ID, tokyoLayout } from './tokyo';
import { buildIwakuraVenue, IWAKURA_COURSE_ID, iwakuraLayout } from './iwakura';
import type { WorldBounds } from './courseWorld';

type TopAt = (x: number, z: number) => number;

/** 作り込んだコースの施設（コースの id ごと）。ここにないコースは共通の景観（スタンド・ピット・ラチなど）だけ */
export interface VenueDef {
  layout(track: CourseTrack): VenueLayout;
  build(track: CourseTrack, topAt: TopAt, layout: VenueLayout, bounds: WorldBounds): Venue;
}

export const VENUES: Record<string, VenueDef> = {
  [KYOTO_COURSE_ID]: {
    layout: kyotoLayout,
    build: (track, topAt, layout) => buildKyotoVenue(track, topAt, layout as KyotoLayout),
  },
  [INTERLAGOS_COURSE_ID]: {
    layout: interlagosLayout,
    build: (track, topAt) => buildInterlagosVenue(track, topAt),
  },
  [MONACO_COURSE_ID]: {
    layout: monacoLayout,
    build: (track, topAt, _layout, bounds) => buildMonacoVenue(track, topAt, bounds),
  },
  [SPA_COURSE_ID]: {
    layout: spaLayout,
    build: (track, topAt, _layout, bounds) => buildSpaVenue(track, topAt, bounds),
  },
  [TOKYO_COURSE_ID]: {
    layout: tokyoLayout,
    build: (track, topAt) => buildTokyoVenue(track, topAt),
  },
  [IWAKURA_COURSE_ID]: {
    layout: iwakuraLayout,
    build: (track, topAt, _layout, bounds) => buildIwakuraVenue(track, topAt, bounds),
  },
  [KAWASAKI_COURSE_ID]: {
    layout: kawasakiLayout,
    build: (track, topAt) => buildKawasakiVenue(track, topAt),
  },
};
