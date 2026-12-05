/**
 * Install persistence now lives in the shared InstallRegistry (one folder for every module).
 * Only the embedded (dongle) behaviour of the remote URL stays module-local.
 */
import { isEmbedded, embeddedEndpoints } from "./embedded";
import {
  saveRemoteInstallUrl as saveShared,
  loadRemoteInstallUrl as loadShared,
  clearRemoteInstallUrl as clearShared,
} from "../../../shared/install-registry";

export {
  saveInstallHandle,
  loadInstallHandle,
  clearInstallHandle,
  queryHandlePermission,
  requestHandlePermission,
  isFileSystemAccessSupported,
  pickInstallFolder,
  saveEditorFolderHandle,
  loadEditorFolderHandle,
  editorFolderPermission,
} from "../../../shared/install-registry";

export function saveRemoteInstallUrl(url: string): void {
  if (!isEmbedded) saveShared(url);
}

export function loadRemoteInstallUrl(): string | null {
  return isEmbedded ? embeddedEndpoints().installHttpBase : loadShared();
}

export function clearRemoteInstallUrl(): void {
  if (!isEmbedded) clearShared();
}
