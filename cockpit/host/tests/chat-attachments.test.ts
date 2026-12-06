import { describe, expect, it } from 'vitest'
import { attachmentLine, MAX_FILE_BYTES, sanitizeFileName, splitAttachmentLines, UPLOAD_ID, withAttachmentLines } from '../src/domain/chat-attachments.js'

const DIR = '/home/u/.eml-cockpit/chat-files/s1'
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

describe('the name a file is stored under', () => {
  it('keeps only the last part of a path', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd')
    expect(sanitizeFileName('a/b\\c.txt')).toBe('c.txt')
  })

  it('names a file that has no usable name "file"', () => {
    expect(sanitizeFileName('..')).toBe('file')
    expect(sanitizeFileName('.')).toBe('file')
    expect(sanitizeFileName('')).toBe('file')
    expect(sanitizeFileName('  ')).toBe('file')
  })

  it('removes control characters and line breaks', () => {
    expect(sanitizeFileName('re\nport\r\u0000\u001f\u007f.pdf')).toBe('report.pdf')
  })

  it('strips leading dots, so nothing is stored hidden', () => {
    expect(sanitizeFileName('.env')).toBe('env')
    expect(sanitizeFileName('...bashrc')).toBe('bashrc')
  })

  it('cuts a long name and keeps its extension', () => {
    const name = sanitizeFileName(`${'a'.repeat(300)}.xlsx`)
    expect(name.endsWith('.xlsx')).toBe(true)
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255)
    expect(name.startsWith('aaaa')).toBe(true)
  })

  it('cuts a long unicode name by its bytes, never inside a character', () => {
    const name = sanitizeFileName(`${'ü'.repeat(200)}.pdf`)
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255)
    expect(name).toMatch(/^ü+\.pdf$/)
  })

  it('keeps unicode and spaces', () => {
    expect(sanitizeFileName('Angebot März 2026 – final.pdf')).toBe('Angebot März 2026 – final.pdf')
  })

  it('replaces the characters a Windows file name cannot hold', () => {
    expect(sanitizeFileName('a<b>c:d"e|f?g*h.txt')).toBe('a_b_c_d_e_f_g_h.txt')
  })
})

describe('the lines that name attached files', () => {
  it('follow the text after a blank line, one per file', () => {
    expect(withAttachmentLines('Look at these', [`${DIR}/${ID}/a.pdf`, `${DIR}/${OTHER_ID}/b.xlsx`])).toBe(
      `Look at these\n\nAttached file: ${DIR}/${ID}/a.pdf\nAttached file: ${DIR}/${OTHER_ID}/b.xlsx`,
    )
  })

  it('are the whole message when there is no text', () => {
    expect(withAttachmentLines('', [`${DIR}/${ID}/a.pdf`])).toBe(attachmentLine(`${DIR}/${ID}/a.pdf`))
    expect(withAttachmentLines('  ', [`${DIR}/${ID}/a.pdf`])).toBe(`Attached file: ${DIR}/${ID}/a.pdf`)
  })

  it('leave a text without files untouched', () => {
    expect(withAttachmentLines('  just text \n', [])).toBe('  just text \n')
  })
})

describe('reading the attached files back out of a stored message', () => {
  it('strips the lines under the session folder, wherever they are, and gives their paths', () => {
    const text = `First\n\nAttached file: ${DIR}/${ID}/a.pdf\n\nSecond\n\nAttached file: ${DIR}/${OTHER_ID}/Q1 report.xlsx`
    expect(splitAttachmentLines(text, DIR)).toEqual({
      text: 'First\n\nSecond',
      paths: [`${DIR}/${ID}/a.pdf`, `${DIR}/${OTHER_ID}/Q1 report.xlsx`],
    })
  })

  it('takes a Windows path under the session folder too', () => {
    const dir = 'C:\\Users\\u\\.eml-cockpit\\chat-files\\s1'
    expect(splitAttachmentLines(`Hi\n\nAttached file: ${dir}\\${ID}\\a.pdf`, dir)).toEqual({ text: 'Hi', paths: [`${dir}\\${ID}\\a.pdf`] })
  })

  it('leaves a line that points outside the folder, at another session, or through ..', () => {
    const kept = [
      `Attached file: /etc/${ID}/passwd`,
      `Attached file: /home/u/.eml-cockpit/chat-files/s2/${ID}/a.pdf`,
      `Attached file: /home/u/.eml-cockpit/chat-files/s10/${ID}/a.pdf`,
      `Attached file: ${DIR}/../s2/${ID}/a.pdf`,
      `Attached file: ${DIR}/${ID}/../../s2/a.pdf`,
      `Attached file: ${DIR}/${ID}/..`,
      `Attached file: ${DIR}/not-an-id/a.pdf`,
      `Look: Attached file: ${DIR}/${ID}/a.pdf`,
    ]
    for (const line of kept) expect(splitAttachmentLines(line, DIR)).toEqual({ text: line, paths: [] })
  })

  it('round-trips with the lines it was sent with', () => {
    const paths = [`${DIR}/${ID}/a.pdf`, `${DIR}/${OTHER_ID}/b c.docx`]
    for (const text of ['Please compare these two', 'Line one\nline two', '']) {
      expect(splitAttachmentLines(withAttachmentLines(text, paths), DIR)).toEqual({ text, paths })
    }
  })

  it('leaves a message without such lines as it is', () => {
    expect(splitAttachmentLines('  as typed\n\n\n', DIR)).toEqual({ text: '  as typed\n\n\n', paths: [] })
  })
})

describe('the limits', () => {
  it('takes a file up to 50 MB and an upload id the host made', () => {
    expect(MAX_FILE_BYTES).toBe(50 * 1024 * 1024)
    expect(UPLOAD_ID.test(ID)).toBe(true)
    expect(UPLOAD_ID.test('../x')).toBe(false)
    expect(UPLOAD_ID.test(`${ID}/..`)).toBe(false)
  })
})
