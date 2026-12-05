import type { CourseTrack } from '../course/CourseTrack';
import { buildKyotoVenue, kyotoLayout, KYOTO_COURSE_ID, type KyotoLayout } from './kyoto';
import { buildInterlagosVenue, INTERLAGOS_COURSE_ID, interlagosLayout } from './interlagos';
import { buildKawasakiVenue, KAWASAKI_COURSE_ID, kawasakiLayout } from './kawasaki';
import type { Venue, VenueLayout } from './venue';

type TopAt = (x: number, z: number) => number;

/** 作り込んだコースの施設（コースの id ごと）。ここにないコースは共通の景観（スタンド・ピット・ラチなど）だけ */
export interface VenueDef {
  layout(track: CourseTrack): VenueLayout;
  build(track: CourseTrack, topAt: TopAt, layout: VenueLayout): Venue;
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
  [KAWASAKI_COURSE_ID]: {
    layout: kawasakiLayout,
    build: (track, topAt) => buildKawasakiVenue(track, topAt),
  },
};
