// Reading Exportify-style playlist CSVs.

export const URI_COLUMN = "Track URI";
export const URL_COLUMN = "Track URL"; // a link instead, in CSVs from other tools
export const NAME_COLUMN = "Track Name";
// Current Exportify writes "Artist Name(s)"; older exports used "Artist Name".
export const ARTIST_COLUMNS = ["Artist Name(s)", "Artist Name"];
export const ALBUM_COLUMN = "Album Name";
// Audio-feature columns Exportify writes, used only by flow order.
export const TEMPO_COLUMN = "Tempo";
export const KEY_COLUMN = "Key";
export const MODE_COLUMN = "Mode";
export const ENERGY_COLUMN = "Energy";
// The code that identifies a recording, for rows without a Track URI.
export const ISRC_COLUMN = "ISRC";

/** `reason` is the short form, for a list where the file is already named. */
export class CsvFormatError extends Error {
  constructor(message, reason = "not a playlist CSV") {
    super(message);
    this.reason = reason;
  }
}

/** RFC 4180 parser: quoted fields, doubled quotes, CRLF/LF, leading BOM. Records
 *  as {row, fields}, without the blank ones; `row` is the spreadsheet row, which
 *  counts them. A quote that isn't closed properly would hide the rows after it
 *  inside one field, so it's an error instead. */
function parseRecords(text, { fileName = "CSV", delimiter = "," } = {}) {
  const records = [];
  let fields = [];
  let field = "";
  let inQuotes = false;
  let quoteLine = 0; // where the last quote was opened
  let line = 1;
  let row = 1;
  const endRecord = () => {
    fields.push(field);
    if (fields.length > 1 || field !== "") records.push({ row, fields });
    fields = [];
    field = "";
    row++;
  };
  const badQuote = () =>
    new CsvFormatError(
      `${fileName}: the quote (") opened on line ${quoteLine} isn't closed properly, so the rows after it can't be read. Fix that line, or export the file again.`,
      `a quote opened on line ${quoteLine} isn't closed properly`
    );
  const newline = /[\r\n]/;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
    if (inQuotes) {
      if (c !== '"') {
        field += c;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = false;
        // Only spaces may follow, up to the end of the field.
        while (text[i + 1] === " ") i++;
        const next = text[i + 1];
        if (next !== undefined && next !== delimiter && !newline.test(next)) throw badQuote();
      }
    } else if (c === '"' && !field.trim()) {
      // A quote later in a field is just a character, as in 12" Mix.
      field = "";
      inQuotes = true;
      quoteLine = line;
    } else if (c === delimiter) {
      fields.push(field);
      field = "";
    } else if (newline.test(c)) {
      if (c === "\r" && text[i + 1] === "\n") {
        i++;
        line++;
      }
      endRecord();
    } else {
      field += c;
    }
  }
  if (inQuotes) throw badQuote();
  if (field !== "" || fields.length) endRecord();
  return records;
}

/** A CSV as arrays of fields, one per record. */
export const parseCsv = (text, options) => parseRecords(text, options).map((r) => r.fields);

const key = (heading) => heading.replace(/\s+/g, " ").trim().toLowerCase();
const HEADINGS = new Map(
  [
    ...[URI_COLUMN, URL_COLUMN, NAME_COLUMN, ...ARTIST_COLUMNS, ALBUM_COLUMN, TEMPO_COLUMN, KEY_COLUMN, MODE_COLUMN, ENERGY_COLUMN],
    ...["Release Date", "Duration (ms)", "Popularity", "Added At", "Genres", "Danceability", "Valence", "ISRC"], // the rest that this page or ai.js reads
  ].map((heading) => [key(heading), heading])
);
const TRACK_COLUMNS = [URI_COLUMN, URL_COLUMN, NAME_COLUMN];

/** What separates the columns: a comma, or the semicolon or tab a spreadsheet
 *  may have saved instead. Judged by which one gives a column this page knows. */
function delimiterOf(text) {
  const first = /[^\r\n\ufeff]+/.exec(text)?.[0] ?? "";
  const known = (d) => first.split(d).some((h) => TRACK_COLUMNS.includes(HEADINGS.get(key(h.replace(/"/g, "")))));
  return [",", ";", "\t"].find(known) ?? ",";
}

/** A playlist CSV as {header, records: [{row, fields}]}. Known headings come out
 *  spelled as Exportify writes them, whatever their case and spacing. Throws
 *  CsvFormatError when there's no column to find tracks by. */
export function readTable(text, fileName = "CSV") {
  const [first, ...records] = parseRecords(text, { fileName, delimiter: delimiterOf(text) });
  const header = (first?.fields ?? []).map((h) => HEADINGS.get(key(h)) ?? h);
  if (!TRACK_COLUMNS.some((c) => header.includes(c))) {
    throw new CsvFormatError(`${fileName}: expected a '${URI_COLUMN}' or '${NAME_COLUMN}' column, found ${JSON.stringify(header)}`);
  }
  return { header, records };
}

/** Exportify separates artists with ";" so names like "Tyler, The Creator" keep
 *  their commas. Older exports used ",". */
export function firstArtist(artists) {
  const sep = artists.includes(";") ? ";" : ",";
  return artists.split(sep)[0].trim();
}

/** A number from a CSV field, or null when blank or not a number. */
function num(s) {
  const n = s === "" ? NaN : Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Rows as {row, uri, name, artists, album, tempo, key, mode, energy, isrc}; `row` is
 *  the spreadsheet row number (header is row 1). tempo/key/mode/energy are
 *  numbers or null. Throws CsvFormatError when there are no rows. */
export function readRows(text, fileName = "CSV") {
  const { header, records } = readTable(text, fileName);
  if (!records.length) throw new CsvFormatError(`${fileName}: this CSV has column headings but no tracks.`, "no tracks in it");
  const col = (name) => header.indexOf(name);
  const artistCol = ARTIST_COLUMNS.map(col).find((i) => i >= 0) ?? -1;
  const get = (rec, i) => (i >= 0 ? (rec[i] ?? "").trim() : "");
  return records.map(({ row, fields: rec }) => ({
    row,
    uri: get(rec, col(URI_COLUMN)) || get(rec, col(URL_COLUMN)),
    name: get(rec, col(NAME_COLUMN)),
    artists: get(rec, artistCol),
    album: get(rec, col(ALBUM_COLUMN)),
    tempo: num(get(rec, col(TEMPO_COLUMN))),
    key: num(get(rec, col(KEY_COLUMN))),
    mode: num(get(rec, col(MODE_COLUMN))),
    energy: num(get(rec, col(ENERGY_COLUMN))),
    isrc: get(rec, col(ISRC_COLUMN)),
  }));
}
