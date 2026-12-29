import { z } from 'zod';

export const WORKSPACE_FILES_MAX_ENTRIES = 200;
export const FILE_PICK_MAX_PATHS = 20;

export const WORKSPACE_FILE_KINDS = ['file', 'directory'] as const;
export type WorkspaceFileKind = (typeof WORKSPACE_FILE_KINDS)[number];

export const workspaceFileKindSchema = z.enum(WORKSPACE_FILE_KINDS);

export const workspaceFileEntrySchema = z
  .object({
    name: z.string().min(1).max(255),
    relativePath: z.string().min(1).max(4096),
    kind: workspaceFileKindSchema
  })
  .strict();
export type WorkspaceFileEntry = z.infer<typeof workspaceFileEntrySchema>;

export const filesListWorkspaceInputSchema = z
  .object({
    root: z.string().trim().min(1).max(4096),
    query: z.string().max(128).optional()
  })
  .strict();
export type FilesListWorkspaceInput = z.infer<typeof filesListWorkspaceInputSchema>;

export const filesListWorkspaceOutputSchema = z
  .object({
    root: z.string().min(1).max(4096),
    entries: z.array(workspaceFileEntrySchema).max(WORKSPACE_FILES_MAX_ENTRIES),
    truncated: z.boolean()
  })
  .strict();
export type FilesListWorkspaceOutput = z.infer<typeof filesListWorkspaceOutputSchema>;

export const FILE_PICK_MODES = ['file', 'folder'] as const;
export type FilePickMode = (typeof FILE_PICK_MODES)[number];

export const filesPickInputSchema = z
  .object({
    mode: z.enum(FILE_PICK_MODES),
    multiple: z.boolean().optional(),
    title: z.string().trim().min(1).max(120).optional()
  })
  .strict();
export type FilesPickInput = z.infer<typeof filesPickInputSchema>;

export const filesPickOutputSchema = z
  .object({
    paths: z.array(z.string().min(1).max(4096)).max(FILE_PICK_MAX_PATHS)
  })
  .strict();
export type FilesPickOutput = z.infer<typeof filesPickOutputSchema>;


export const filesOpenInputSchema = z
  .object({
    path: z.string().trim().min(1).max(4096)
  })
  .strict();
export type FilesOpenInput = z.infer<typeof filesOpenInputSchema>;

export const filesOpenOutputSchema = z
  .object({
    opened: z.boolean(),
    error: z.string().max(500).nullable().optional()
  })
  .strict();
export type FilesOpenOutput = z.infer<typeof filesOpenOutputSchema>;
