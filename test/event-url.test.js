const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function browser() {
  const fields = Object.fromEntries(['reference', 'url', 'attachments'].map(name => [name, {value: ''}]));
  const imagePositionX = {value: '50', addEventListener() {}};
  const imagePositionY = {value: '50', addEventListener() {}};
  const elements = {
    eventForm: {elements: fields, reset() {}, reportValidity: () => true},
    weekdayList: {innerHTML: ''},
    imageFiles: {},
    selectedFiles: {},
    imagePositionX,
    imagePositionY,
    imagePositionXValue: {textContent: ''},
    imagePositionYValue: {textContent: ''},
    imagePreviewImage: {style: {}, hidden: true, removeAttribute() {}},
    imagePreviewPlaceholder: {hidden: false},
    ftpStatus: {},
    savedEventsList: {},
    savedEventsStatus: {},
    category: {value: ''},
    addWeekdayBtn: {},
    refreshEventsBtn: {},
    ftpUploadBtn: {},
    resetBtn: {}
  };
  for (const element of Object.values(elements)) element.addEventListener = () => {};
  const requests = [];
  const context = vm.createContext({
    document: {getElementById: id => elements[id], querySelector: () => ({offsetTop: 0})},
    window: {scrollTo() {}},
    fetch: url => url === '/api/events'
      ? Promise.resolve({ok: true, json: async () => ({ok: true, events: [], imagePositions: {WID789: {x: 26, y: 74}}})})
      : new Promise(resolve => requests.push(resolve)),
    encodeURIComponent
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'script.js'), 'utf8'), context);
  return {context, fields, elements, requests};
}

test('new and edited events display the URL for their own reference', async () => {
  const {context, fields, requests} = browser();
  requests[0]({ok: true, json: async () => ({ok: true, reference: 'WID123'})});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fields.url.value, 'https://www.gasthofzumwidder.ch/json-calendar-event/wid123');
  context.loadEvent({reference: 'WID456', url: 'https://old.example/'});
  assert.equal(fields.url.value, 'https://www.gasthofzumwidder.ch/json-calendar-event/wid456');
});

test('a late reference response cannot overwrite an event being edited', async () => {
  const {context, fields, requests} = browser();
  context.loadEvent({reference: 'WID999'});
  requests[0]({ok: true, json: async () => ({ok: true, reference: 'WID000'})});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fields.reference.value, 'WID999');
  assert.equal(fields.url.value, 'https://www.gasthofzumwidder.ch/json-calendar-event/wid999');
});

test('editing a saved event restores its separate crop position', async () => {
  const {context, elements} = browser();
  await new Promise(resolve => setImmediate(resolve));
  context.loadEvent({reference: 'WID789', image: 'https://example.com/image.jpg'});
  assert.equal(elements.imagePositionX.value, 26);
  assert.equal(elements.imagePositionY.value, 74);
  assert.equal(elements.imagePreviewImage.src, 'https://example.com/image.jpg');
  assert.equal(elements.imagePreviewImage.style.objectPosition, '26% 74%');
});

test('saving generates the URL from the reference and rejects missing references', async () => {
  const remoteFiles = {};
  class SftpClient {
    async connect() {}
    async mkdir() {}
    async exists(file) { return Object.prototype.hasOwnProperty.call(remoteFiles, file); }
    async get(file) { return remoteFiles[file]; }
    async put(data, file) { remoteFiles[file] = Buffer.from(data); }
    async end() {}
  }
  const context = vm.createContext({
    require(name) {
      if (name === 'dotenv') return {config() {}};
      if (name === 'ssh2-sftp-client') return SftpClient;
      if (name === 'http') return {createServer: () => ({listen() {}})};
      return require(name);
    },
    __dirname: root,
    process: {env: {SFTP_BASE_DIR: '/calendar', SFTP_HOST: 'example', SFTP_USER: 'user', SFTP_PASSWORD: 'password'}},
    Buffer,
    URL,
    console
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), context);
  await context.uploadToSftp({event: {reference: 'WID123', url: 'https://old.example/', image_position_x: 28}, imagePosition: {x: 28, y: 72}, files: []});
  const eventJson = JSON.parse(remoteFiles['/calendar/199.json'].toString());
  assert.equal(eventJson[0].url, 'https://www.gasthofzumwidder.ch/json-calendar-event/wid123');
  assert.equal('imagePosition' in eventJson[0], false);
  assert.equal('image_position_x' in eventJson[0], false);
  assert.deepEqual(JSON.parse(remoteFiles['/calendar/199-image-positions.json'].toString()), {WID123: {x: 28, y: 72}});

  await context.uploadToSftp({event: {reference: 'WID123'}, imagePosition: {x: 50, y: 50}, files: []});
  assert.deepEqual(JSON.parse(remoteFiles['/calendar/199-image-positions.json'].toString()), {});
  await context.uploadToSftp({event: {reference: 'WID123'}, imagePosition: {x: 12, y: 34}, files: []});
  await context.deleteEvent('WID123');
  assert.deepEqual(JSON.parse(remoteFiles['/calendar/199-image-positions.json'].toString()), {});
  await assert.rejects(context.uploadToSftp({event: {}, files: []}), /reference is required/);
});
