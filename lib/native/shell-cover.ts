/**
 * Keeps the page hidden in the native shell until its app lock or onboarding
 * screen is drawn.
 *
 * The server's HTML carries the real page (ISS-120), account and orders
 * included. In the shell, whether the lock applies is known only to
 * `NativeShellProvider`'s first effect, so without this the customer's orders
 * would show until the scripts had run, in front of a lock that exists to hide
 * them. Runs inline in <head>, before the body paints; the provider removes the
 * attribute. In a browser it does nothing.
 */
export const SHELL_COVER_ATTRIBUTE = "data-shell-cover";

export const SHELL_COVER_SCRIPT =
  "(function(w){var c=w.Capacitor;if(!c||!c.isNativePlatform||!c.isNativePlatform())return;var hide=true;" +
  'try{var s=w.localStorage;hide=s.getItem("ve_biometric_enabled")==="true"||s.getItem("ve_onboarded")!=="true";}catch(e){}' +
  `if(hide)w.document.documentElement.setAttribute("${SHELL_COVER_ATTRIBUTE}","");})(window);`;
