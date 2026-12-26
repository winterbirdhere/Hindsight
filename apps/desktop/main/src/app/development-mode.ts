import { app } from "electron";
import { environment } from "../environments/environment";

/**
 * Loads the page from the local development server, with weaker web security. The page can use Node, so an installed
 * copy never does this, whatever its environment says: any program can listen on that port.
 */
export function isDevelopmentMode(): boolean {
  if (app.isPackaged) return false;
  return !environment.production || !!process.env.ELECTRON_IS_DEV;
}
