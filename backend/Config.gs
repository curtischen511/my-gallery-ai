/**
 * My Gallery AI — 系統設定
 * 本檔不含任何機密。AI 金鑰等機密存放在 Script Properties。
 */
const APP = {
  NAME: 'My Gallery AI',
  VERSION: '2.0.0-a2',
  SCHEMA_VERSION: 5,
  ROOT_FOLDER: 'My_Gallery_AI',
  DB_NAME: 'My_Gallery_AI_DB',
  TZ: 'Asia/Taipei',
  // Google Cloud OAuth 用戶端 ID（非機密）。也可存於 Script Property: OAUTH_CLIENT_ID
  OAUTH_CLIENT_ID: '636781736646-n9j03hln04ij3uvtor46t533mf4n7m71.apps.googleusercontent.com',
  SESSION_DAYS: 30,
  CHUNK_SIZE: 4 * 1024 * 1024,          // 每塊 4MB（必須為 256KB 倍數）
  MAX_ORIGINAL_INLINE: 40 * 1024 * 1024,  // 透過 API 回傳原檔的上限
  BACKUP_KEEP: 30,
  LIST_MAX: 200,
};

const SYS_FOLDERS = {
  thumbs: '90_縮圖',
  previews: '91_預覽',
  backup: '99_系統備份',
  recycle: '99_系統備份/回收',
};

/**
 * 六大分類。schema 定義 Extra(JSON) 欄位，前端依此自動產生編輯表單。
 * type: text | textarea | number | url | date | select | multiselect
 */
const CATEGORIES = [
  {
    id: 'food', name: '美食收藏', folder: '01_美食', sort: 1,
    schema: [
      { key: 'shop_name', label: '店家名稱', type: 'text' },
      { key: 'food_name', label: '食物名稱', type: 'text' },
      { key: 'food_type', label: '食物類別', type: 'text' },
      { key: 'address', label: '地址', type: 'text' },
      { key: 'area', label: '區域（例：青埔、八德）', type: 'text' },
      { key: 'map_url', label: '地圖位置', type: 'url' },
      { key: 'price', label: '價格', type: 'number' },
      { key: 'review', label: '個人評價', type: 'textarea' },
    ],
  },
  {
    id: 'quote', name: '名言金句', folder: '02_名言金句', sort: 2,
    schema: [
      { key: 'ocr_raw', label: '原始辨識文字', type: 'textarea', readonlyAfterSet: true },
      { key: 'text_corrected', label: '修正後文字', type: 'textarea' },
      { key: 'headline', label: '標題', type: 'text' },
      { key: 'key_sentence', label: '關鍵句', type: 'textarea' },
      { key: 'meaning', label: '含義', type: 'textarea' },
      { key: 'author', label: '作者', type: 'text' },
      { key: 'source', label: '出處', type: 'text' },
    ],
  },
  {
    id: 'photo', name: '美圖收藏', folder: '03_美圖', sort: 3,
    schema: [
      { key: 'subject', label: '主體', type: 'text' },
      { key: 'scene', label: '場景', type: 'text' },
      { key: 'colors', label: '色彩', type: 'text' },
      { key: 'style', label: '風格', type: 'text' },
      { key: 'photo_tags', label: '圖片標籤', type: 'multiselect',
        options: ['自然', '風景', '建築', '人物', '動物', '攝影', '藝術', '設計'] },
    ],
  },
  {
    id: 'ppt', name: 'PPT 收藏', folder: '04_PPT', sort: 4,
    schema: [
      { key: 'deck_name', label: '簡報名稱', type: 'text' },
      { key: 'topic', label: '主題', type: 'text' },
      { key: 'purpose', label: '用途', type: 'text' },
      { key: 'design_style', label: '設計風格', type: 'text' },
      { key: 'palette', label: '配色', type: 'text' },
      { key: 'layout_features', label: '版面特色', type: 'textarea' },
      { key: 'reference_value', label: '參考價值', type: 'textarea' },
    ],
  },
  {
    id: 'ui', name: 'UI 介面收藏', folder: '05_UI介面', sort: 5,
    schema: [
      { key: 'product_name', label: '軟體／網站／App 名稱', type: 'text' },
      { key: 'product_type', label: '產品類型', type: 'select', options: ['軟體', '網站', 'App'] },
      { key: 'ui_types', label: 'UI 分類', type: 'multiselect',
        options: ['Dashboard', '首頁', '表格', '圖表', '表單', '手機介面', '網頁介面', '專案管理', '資料視覺化'] },
      { key: 'layout', label: '版面設計', type: 'textarea' },
      { key: 'palette', label: '配色', type: 'text' },
      { key: 'features', label: '功能特色', type: 'textarea' },
      { key: 'takeaways', label: '值得參考的地方', type: 'textarea' },
    ],
  },
  {
    id: 'travel', name: '旅遊紀錄', folder: '06_旅遊', sort: 6,
    schema: [
      { key: 'spot_name', label: '景點名稱', type: 'text' },
      { key: 'day_no', label: '第幾天', type: 'number' },
      { key: 'spot_order', label: '景點順序', type: 'number' },
      { key: 'transport', label: '交通方式', type: 'text' },
      { key: 'accommodation', label: '住宿', type: 'text' },
    ],
  },
];

/** 工作表欄位定義。新增欄位只需加在陣列尾端，setup 會自動補上。 */
const SHEETS = {
  Gallery: [
    'ID', 'Category', 'Title', 'Original_File_ID', 'Thumbnail_File_ID', 'Original_File_Name',
    'Upload_Date', 'Event_Date', 'Country', 'City', 'Location', 'Tags', 'Rating', 'Is_Favorite',
    'AI_Analysis', 'Description', 'Notes', 'Status',
    'Extra', 'Field_Status', 'Mime_Type', 'Size', 'Width', 'Height', 'File_Hash', 'Upload_ID',
    'Travel_ID', 'AI_Status', 'Created_At', 'Updated_At', 'Version', 'Deleted_At',
    'Group_ID', 'Group_Order', 'Preview_File_ID',
  ],
  // 組合：多張屬於同一份（例如同一份簡報的多頁），檔案放在同一個 Drive 子資料夾
  Groups: ['ID', 'Title', 'Category', 'Folder_ID', 'Created_At', 'Updated_At', 'Cover_Item_ID'],
  Categories: ['ID', 'Name', 'Folder_ID', 'Cover_Item_ID', 'Sort', 'Field_Schema', 'Item_Count', 'Updated_At'],
  Tags: ['Tag', 'Category', 'Count', 'Created_At', 'Updated_At'],
  Travel: [
    'ID', 'Title', 'Country', 'Cities', 'Start_Date', 'End_Date', 'Cover_Item_ID', 'Accommodation',
    'Summary', 'Notes', 'Field_Status', 'Status', 'Created_At', 'Updated_At', 'Version',
  ],
  Travel_Days: ['ID', 'Travel_ID', 'Day_No', 'Date', 'City', 'Itinerary', 'Transport', 'Accommodation', 'Notes', 'Item_IDs'],
  Settings: ['Key', 'Value', 'Updated_At'],
  Upload_Log: [
    'Upload_ID', 'Item_ID', 'Category', 'File_Name', 'Mime_Type', 'File_Hash', 'Size', 'Status',
    'File_ID', 'Session_URI', 'Error', 'Device', 'Started_At', 'Finished_At', 'Group_ID',
  ],
};

/** JSON 型別欄位（讀取時自動解析） */
const JSON_COLUMNS = ['AI_Analysis', 'Extra', 'Field_Status', 'Field_Schema'];
const NUMBER_COLUMNS = ['Rating', 'Size', 'Width', 'Height', 'Version', 'Sort', 'Item_Count', 'Count', 'Day_No', 'Group_Order'];
const BOOL_COLUMNS = ['Is_Favorite'];

/** 使用者可修改的 Gallery 欄位 */
const EDITABLE_FIELDS = [
  'Category', 'Title', 'Event_Date', 'Country', 'City', 'Location', 'Tags', 'Rating', 'Is_Favorite',
  'Description', 'Notes', 'Extra', 'Field_Status', 'Status', 'Travel_ID',
];

const CATEGORY_IDS = CATEGORIES.map(c => c.id);
