export const keywordTemplate = {
  name: 'nama_keyword',
  match: ['pemicu1', 'pemicu2'],
  reply: [
    `{store} ─〔 𝗝𝗨𝗗𝗨𝗟 〕─ 🍿`,
    ``,
    `Halo {name}, tulis jawaban di sini.`,
    `Ketik *list* buat daftar app 🧸`,
  ].join('\n'),
};

export const keywordTemplateFile = {
  name: 'nama_keyword',
  match: ['pemicu1', 'pemicu2'],
  replyFile: 'C:/Users/INFINIX/Downloads/──〔 NAMA FILE 〕──.txt',
};
