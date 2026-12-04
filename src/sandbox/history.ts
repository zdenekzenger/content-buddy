import { summarizeHistory } from "../shared/history.ts";
import { loadLedger, readLastImport } from "./store.ts";
import { post } from "./util.ts";

/** Past reviews come from the records stored in the file, so they are there after the plugin is closed and reopened. */
export function sendHistory(): void {
  const ledger = loadLedger();
  post({ type: "LAST_IMPORT", lastImport: readLastImport() });
  post({ type: "HISTORY", entries: summarizeHistory(ledger.byId.values()), currentPage: figma.currentPage.name });
}

/** Go to a page that has past reviews. Returns false when it no longer exists. */
export async function openHistoryPage(pageName: string): Promise<boolean> {
  const page = figma.root.children.find((p) => p.name === pageName);
  if (!page) return false;
  if (page.id !== figma.currentPage.id) await figma.setCurrentPageAsync(page);
  return true;
}
