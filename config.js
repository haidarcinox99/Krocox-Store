export const config = {
  storeName: 'KROCOX.STORE',

  replyInGroups: true,
  typingDelayMs: 700,
  minReplyIntervalMs: 1200,

  keywords: [
    {
      name: 'alight motion',
      match: ['am', 'alight motion', 'alight'],
      replyFile: 'data/──〔 ALIGHT MOTION 〕──.txt',
    },
  ],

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
    template: '@x',
    replyPerApp: `Halo {name}, kamu memilih *{app}* 🍿 Silakan tanyakan stok & harga ke admin ya, nanti admin bantu cek. Ketik *list* buat lihat app lain 🧸 KROCOX.STORE`,
  },

  autoReplyAll: {
    enabled: true,
    reply: `Halo {name}! Pesan kamu sudah masuk di {store} 🍿 Sabar ya, admin lagi cek stok & harga. Ketik *list* buat daftar app 🧸`,
  },

  log: {
    dir: './logs',
    fileName: 'messages',
  },
};
