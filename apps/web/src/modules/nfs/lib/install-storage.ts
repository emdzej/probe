/** Install persistence lives in the shared InstallRegistry (one folder for every module). */
export {
  saveInstallHandle,
  loadInstallHandle,
  clearInstallHandle,
  queryHandlePermission,
  requestHandlePermission,
  isFileSystemAccessSupported,
  pickInstallFolder,
  saveRemoteInstallUrl,
  loadRemoteInstallUrl,
  clearRemoteInstallUrl,
} from "../../../shared/install-registry";
