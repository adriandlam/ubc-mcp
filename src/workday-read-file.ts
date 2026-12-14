import * as z from 'zod/v4';
import { type Content, text, type Tool, tool } from './mcp';
import { officeText } from './office';
import type { Workday, WorkdayFile } from './workday';

export function workdayReadFile(wd: Workday): Tool {
  return tool({
    name: 'workday_read_file',
    title: 'Read a Workday file',
    description: `Read a file from Workday, such as a student statement in My Reports (2997$1605) or a document attached to a page: pass its /repository-doc/ path, which workday_get shows next to the file's name.
PDFs and images come back as the file itself, Word, PowerPoint and Excel files (.docx, .pptx, .xlsx) as their text, and text files as text.`,
    inputSchema: z.object({ file: z.string().min(1).describe('The /ubc/repository-doc/... path from workday_get') }),
    async run({ file }) {
      return fileContent(await wd.download(file));
    },
  });
}

/** Turns a downloaded file into content the model can read, or a link to it. Nothing is written to disk. */
function fileContent(f: WorkdayFile): Content[] {
  const header = text(`${f.name} (${f.type}, ${f.bytes.length} bytes)`);
  const base64 = () => Buffer.from(f.bytes).toString('base64');
  const link = (why: string) => [header, text(`${why} The user can open it in Workday: ${f.url}`)];

  if (f.type === 'application/pdf') return [header, { type: 'resource', resource: { uri: f.url, mimeType: f.type, blob: base64() } }];
  if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) return [header, { type: 'image', data: base64(), mimeType: f.type }];
  try {
    const office = officeText(f.name, f.type, f.bytes);
    if (office !== undefined) return [header, text(office)];
  } catch {
    return link("This Office file couldn't be read.");
  }
  if (/^text\/|^application\/(json|xml|csv)$/.test(f.type)) return [header, text(new TextDecoder().decode(f.bytes))];
  return link("This type can't be passed to the model.");
}
