/**
 * The install itself is the shared data source (shared/data-source.svelte.ts, chosen in the shell header).
 * What stays INPA-only is the IPS editor's read/write project folder.
 */
export {
  saveEditorFolderHandle,
  loadEditorFolderHandle,
  editorFolderPermission,
} from "../../../shared/install-registry";
