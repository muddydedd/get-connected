import { MOTION_STORAGE_KEY, THEME_STORAGE_KEY } from './preferences'

/**
 * Inline, render-blocking script placed in <head> before anything paints.
 *
 * It reads the guest's device preferences and sets `data-theme` /
 * `data-motion` on <html> before the body exists, so the stored theme is
 * already applied on the very first paint (no flash) and the server HTML and
 * first client render agree on Crimson Night as the baseline. Any storage
 * failure falls back to the default theme. The keys and the theme list are
 * injected from the shared constants so the script cannot drift from
 * src/lib/preferences.ts.
 */
export const THEME_BOOT_SCRIPT =
  '(function(){var d=document.documentElement;var k=["CRIMSON_NIGHT","SAKURA_PINK","MONOCHROME","PURE_LIGHT"];var t=null;var m=null;' +
  'try{t=window.localStorage.getItem(' +
  JSON.stringify(THEME_STORAGE_KEY) +
  ')}catch(e){}' +
  'd.setAttribute("data-theme",k.indexOf(t)>=0?t:"CRIMSON_NIGHT");' +
  'try{m=window.localStorage.getItem(' +
  JSON.stringify(MOTION_STORAGE_KEY) +
  ')}catch(e){}' +
  'if(m==="on"){d.setAttribute("data-motion","on")}})();'
