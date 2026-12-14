export const config = {
  storeName: 'KROCOX.STORE',
  ownerNumbers: [],
  legacyGroupJids: ['120363430285845585@g.us', '120363429913708287@g.us'],

  replyInGroups: true,
  typingDelayMs: 700,
  minReplyIntervalMs: 1200,

  keywords: [],

  addList: {
    command: '.addlist',
    file: './custom-keywords.json',
  },

  commands: {
    addList: ['.addlist', 'addlist'],
    deleteList: ['.deletelist', 'deletelist'],
    renameList: ['.renamelist', 'renamelist'],
    resetList: ['.resetlist', 'resetlist'],
    setList: ['.setlist', 'setlist'],
    updateList: ['.updatelist', 'updatelist'],
    addItem: ['.additem', 'additem', 'tambahitem'],
    deleteItem: ['.deleteitem', 'deleteitem', 'hapusitem'],
    renameItem: ['.renameitem', 'renameitem'],
    setStore: ['.setstore', 'setstore'],
    setName: ['.setname', 'setname'],
    setDurasi: ['.setdurasi', 'setdurasi'],
    cekExpiry: ['.cekexpiry', 'cekexpiry'],
    setDone: ['.setdone', 'setdone'],
    setProses: ['.setproses', 'setproses'],
    done: ['done', 'd', 'selesai'],
    proses: ['proses'],
  },

  receipt: {
    file: './bot-state.json',
    done: {
      status: 'SUCCESS',
      template: [
        `_*TRANSAKSI BERHASIL「 ✅ 」*_`,
        ``,
        `⏰ Jam      :  @time`,
        `📅 Tanggal  : @date`,
        `📂 Grup     : @grub`,
        `📝 Catatan  : @catatan`,
        ``,
        `@sender Terima kasih sudah order`,
      ].join('\n'),
    },
    proses: {
      status: 'PROCESS',
      template: [
        `_*TRANSAKSI PENDING ✅ 」*_`,
        ``,
        `⏰ Jam      :  @time`,
        `📅 Tanggal  : @date`,
        `📂 Grup     : @grub`,
        `📝 Catatan  : @catatan`,
        ``,
        `@sender Terima kasih sudah order`,
      ].join('\n'),
    },
  },

  groupToggle: {
    open: '.open',
    close: '.close',
  },

  list: {
    keyword: 'list',
    file: 'data/「 𝗟𝗜𝗦𝗧 𝗠𝗘𝗡𝗨 𝗦𝗧𝗢𝗥𝗘 」.txt',
    appPrefix: '𐚁๋࣭⭑',
    timeZone: 'Asia/Jakarta',
    template: [
      `「 𝗟𝗜𝗦𝗧 𝗠𝗘𝗡𝗨 𝗦𝗧𝗢𝗥𝗘 」`,
      `ᯤ.﹀﹀﹀﹀﹀﹀﹀﹀﹀.ᯤ`,
      `⊱┊ *𝑵𝒚𝒂𝒓𝒊 𝑨𝒑𝒂 𝑵𝒊𝒄𝒉?* @name`,
      `⊱┊ *Selamat @greeting🌝*`,
      `⊱┊ *Tanggal : @date*`,
      `⊱┊ *Jam : @time WIB*`,
      `        ﹉﹉﹉﹉﹉﹉﹉﹉`,
      ``,
      `@x`,
      ``,
      `🍿〔 RULES RESELER KROCOX.STORE 〕🧸`,
      `▫️ Ketik nama list katalog di atas`,
      `▫️ Jangan chat bot , chat bot denda 150k`,
      `▫️ Dilarang spam bot | Ketahuan spam = denda 100K`,
      `▫️ Transaksi yang sah hanya ke admin grup`,
      `▫️ Wajib jujur dalam bertransaksi`,
      `━━━━━━━━━━━━━━━━━━ ✨ Happy Order & Happy Selling! ✨ KROCOX.STORE 🍿`,
    ].join('\n'),
    replyPerApp: `Halo {name}, kamu memilih *{app}* 🍿 Silakan tanyakan stok & harga ke admin ya, nanti admin bantu cek. Ketik *list* buat lihat app lain 🧸 KROCOX.STORE`,
  },

  autoReplyAll: {
    enabled: false,
    reply: `Halo {name}! Pesan kamu sudah masuk di {store} 🍿 Sabar ya, admin lagi cek stok & harga. Ketik *list* buat daftar app 🧸`,
  },

  log: {
    dir: './logs',
    fileName: 'messages',
  },
};
