import Papa from 'papaparse';

const consent = '同窓会サイトの参加予定メンバー欄へ掲載可否\nご協力お願いします！';
const attendeeFields = [consent, '【掲載内容】クラス', '【掲載内容】名前',
  '【掲載内容】部活　＊任意', '【掲載内容】ひとこと！意気込みなど　＊任意'];
const quizFields = ['問題文'];

export async function publicFeed(path, env) {
  const attendees = path === '/public-attendees.csv';
  const configured = attendees ? env.PUBLIC_ATTENDEES_SHEET_ID : env.PUBLIC_QUIZ_SHEET_ID;
  const preview = env.FUNCTIONS_EMULATOR === 'true' && !configured;
  const previewSheet = attendees ? env.PREVIEW_ATTENDEES_SHEET_ID : env.PREVIEW_QUIZ_SHEET_ID;
  const source = attendees ? env.SOURCE_ATTENDEES_SHEET_ID : env.SOURCE_QUIZ_SHEET_ID;
  const sheet = configured || (preview ? previewSheet : '') || source;
  const fields = attendees ? attendeeFields : quizFields;
  if (!sheet || !/^[\w-]+$/.test(sheet)) return new Response('', { status: 503 });

  try {
    const upstream = await fetch('https://docs.google.com/spreadsheets/d/' + sheet + '/export?format=csv', {
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok || !upstream.headers.get('Content-Type')?.includes('csv')) {
      return new Response('', { status: 502 });
    }
    const { data, errors, meta } = Papa.parse(await upstream.text(), { delimiter: ',', header: true, skipEmptyLines: 'greedy' });
    const available = meta.fields ?? [];
    if (errors.length || (configured && available.length !== fields.length) ||
        !fields.every(field => available.includes(field))) {
      return new Response('', { status: 502 });
    }
    const published = attendees
      ? data.filter(row => /^掲載OK(?:\s|！|!|$)/u.test(row[consent]) && row['【掲載内容】名前'].trim())
      : data.filter(row => row['問題文'].trim());
    const rows = published.map(row => fields.map(field => row[field]));
    return new Response(Papa.unparse({ fields, data: rows }, { escapeFormulae: true }), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=60' },
    });
  } catch {
    return new Response('', { status: 502 });
  }
}
