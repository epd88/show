let bleDevice, gattServer;
let epdService, epdCharacteristic;
let reconnectTrys = 0;

let canvas, ctx;
let startTime;

const EpdCmd = {
  SET_PINS:  0x00,
  INIT:      0x01,
  CLEAR:     0x02,
  SEND_CMD:  0x03,
  SEND_DATA: 0x04,
  REFRESH:   0x05,
  SLEEP:     0x06,

  SET_TIME:  0x20,

  SET_CONFIG: 0x90,
  SYS_RESET:  0x91,
  SYS_SLEEP:  0x92,
  CFG_ERASE:  0x99,
};

function resetVariables() {
  gattServer = null;
  epdService = null;
  epdCharacteristic = null;
  document.getElementById("log").value = '';
}

async function handleError(error) {
  console.error(error);
  resetVariables();
  if (bleDevice == null)
    return;
  if (reconnectTrys <= 5) {
    reconnectTrys++;
    await connect();
  }
  else {
    addLog("连接失败！");
    reconnectTrys = 0;
  }
}

async function write(cmd, data, withResponse=true) {
  if (!epdCharacteristic) {
    addLog("服务不可用，请检查蓝牙连接");
    return false;
  }
  let payload = [cmd];
  if (data) {
    if (typeof data == 'string') data = hex2bytes(data);
    if (data instanceof Uint8Array) data = Array.from(data);
    payload.push(...data)
  }
  addLog(`<span class="action">⇑</span> ${bytes2hex(payload)}`);
  try {
    if (withResponse)
      await epdCharacteristic.writeValueWithResponse(Uint8Array.from(payload));
    else
      await epdCharacteristic.writeValueWithoutResponse(Uint8Array.from(payload));
  } catch (e) {
    console.error(e);
    if (e.message) addLog(e.message);
    return false;
  }
  return true;
}

async function epdWrite(cmd, data) {
  const chunkSize = document.getElementById('mtusize').value - 1;
  const interleavedCount = document.getElementById('interleavedcount').value;
  const count = Math.round(data.length / chunkSize);
  let chunkIdx = 0;
  let noReplyCount = interleavedCount;

  if (typeof data == 'string') data = hex2bytes(data);

  await write(EpdCmd.SEND_CMD, [cmd]);
  for (let i = 0; i < data.length; i += chunkSize) {
    let currentTime = (new Date().getTime() - startTime) / 1000.0;
    setStatus(`命令：0x${cmd.toString(16)}, 数据块: ${chunkIdx+1}/${count+1}, 总用时: ${currentTime}s`);
    if (noReplyCount > 0) {
      await write(EpdCmd.SEND_DATA, data.slice(i, i + chunkSize), false);
      noReplyCount--;
    } else {
      await write(EpdCmd.SEND_DATA, data.slice(i, i + chunkSize), true);
      noReplyCount = interleavedCount;
    }
    chunkIdx++;
  }
}

async function setDriver() {
  await write(EpdCmd.SET_PINS, document.getElementById("epdpins").value);
  await write(EpdCmd.INIT, document.getElementById("epddriver").value);
}

async function syncTime(mode) {
  const timestamp = new Date().getTime() / 1000;
  const data = new Uint8Array([
    (timestamp >> 24) & 0xFF,
    (timestamp >> 16) & 0xFF,
    (timestamp >> 8) & 0xFF,
    timestamp & 0xFF,
    -(new Date().getTimezoneOffset() / 60),
    mode
  ]);
  if(await write(EpdCmd.SET_TIME, data)) {
    addLog("时间已同步！");
  }
}

async function clearScreen() {
  if(confirm('确认清除屏幕内容?')) {
    await write(EpdCmd.CLEAR);
  }
}

async function sendcmd() {
  const cmdTXT = document.getElementById('cmdTXT').value;
  if (cmdTXT == '') return;
  const bytes = hex2bytes(cmdTXT);
  await write(bytes[0], bytes.length > 1 ? bytes.slice(1) : null);
}


// 250x128 画布 → 自动宽高对调 → 输出墨水屏正确数据
async function canvas2bytes_EPD_ROTATED(canvas) {
  const ctx = canvas.getContext('2d');
  const W = 250;  // 画布宽
  const H = 128;  // 画布高
  const EPD_W = 122;
  const EPD_H = 250;

  const imageData = ctx.getImageData(0, 0, W, H);
  const data = imageData.data;

  // 输出：墨水屏正确数组
  const bw = new Uint8Array((EPD_W * EPD_H) / 8);
  bw.fill(0xFF);

  for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
          const idx = (y * W + x) * 4;
          const r = data[idx];
          const g = data[idx+1];
          const b = data[idx+2];
          const gray = 0.299*r + 0.587*g + 0.114*b;

          // 宽高对调核心映射
          const screenX = y;
          const screenY = W - 1 - x;

          if (screenX >= EPD_W || screenY >= EPD_H) continue;

          const bytePos = Math.floor(screenY * Math.ceil(EPD_W/8) + screenX / 8);
          const bitPos = 7 - (screenX % 8);

          if (gray < 128) {
              bw[bytePos] &= ~(1 << bitPos);
          }
      }
  }

  return { bw, red: new Uint8Array(bw.length).fill(0xFF) };
}

function ROTATE_3(canvas) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 250;
  const ctx = c.getContext('2d');
  ctx.translate(0, 250);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(canvas, 0, 0);
  return c;
}



async function sendimg() {
  const status = document.getElementById("status");
  const driver = document.getElementById("epddriver").value;
  const mode = document.getElementById('dithering').value;

  if (mode === '') {
    alert('请选择一种取模算法！');
    return;
  }

  startTime = new Date().getTime();
  status.parentElement.style.display = "block";

  const canvas = document.getElementById("canvas");
  
   // ==========================================
  // 屏幕旋转2.13
  // ==========================================
  const out = ROTATE_3(canvas); 


  if (mode.startsWith('bwr')) {
    const invert = (driver === '02') || (driver === '05');
    await epdWrite(driver === "02" ? 0x24 : 0x10, canvas2bytes(out, 'bw'));
    await epdWrite(driver === "02" ? 0x26 : 0x13, canvas2bytes(out, 'red', invert));
  } else {
    await epdWrite(driver === "04" ? 0x24 : 0x13, canvas2bytes(out, 'bw'));
  }

  await write(EpdCmd.REFRESH);

  const sendTime = (new Date().getTime() - startTime) / 1000.0;
  addLog(`发送完成！耗时: ${sendTime}s`);
  setStatus(`发送完成！耗时: ${sendTime}s`);
  setTimeout(() => {
    status.parentElement.style.display = "none";
  }, 5000);




}


// ==========================================
// 画布上画
// ==========================================
function drawTag() {

  const canvas = document.getElementById("canvas");
  const ctx = canvas.getContext("2d");
  
  // 清空画布
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  
   // ========== 加一个灰色背景矩形 ==========
   ctx.fillStyle = "red";
   // x, y, 宽度, 高度
   ctx.fillRect(0, 0, 250, 48);


  //商品名称
  ctx.textAlign = "left";
  ctx.fillStyle = "white";  
  const productName = document.getElementById("productName").value;
  let productNameSize = productName.length < 9 ? '30px' : '25px'; 
  ctx.font = productNameSize + " 'KaiTi', sans-serif";
  ctx.fillText(productName, 3, 37);





  //商品金额
  ctx.textAlign = "center";
  const fontFamily = document.getElementById('font-family').value;
  const fontSize = document.getElementById('font-size').value;
  const fontWeight = document.getElementById('font-weight').value;
  const fontTag = document.getElementById('font-tag').value;

  // Build font style string
  let fontStyle = fontWeight == '' ? '' : 'bold ';
  fontStyle += fontSize + 'px ';
  fontStyle += fontFamily;
  ctx.font = fontStyle;
  ctx.fillStyle = "red";
  let cx = canvas.width / 2; // 中心X
  const productPrice =  document.getElementById("productPrice").value;
  let priceWidth = ctx.measureText(productPrice).width;


  let xn = 42;

  let intPrice, dotPrice;

  if(productPrice.includes('.')) {
    [intPrice, dotPrice] = productPrice.split('.');
    dotPrice = '.' + dotPrice;

  } else {
    intPrice = productPrice;
    dotPrice = '';
  }

  
      //微调小数点位置 和 人民币符号位置
    switch(intPrice.length) {
      case 1:
        xn = 42;
        break;
      case 2:
        xn = 71;
        break;
      case 3:
        xn = 85;
        break;
      case 4:
        xn = 102;
        break;
      default:
        xn = 102;
    }

  if(dotPrice!=''){
    ctx.font = "bold 40px 'Arial' "; 
    ctx.fillText(dotPrice, cx + xn   , 85);
  }


  ctx.font = "bold 75px 'Arial' "; // 小一号
  ctx.fillText(intPrice, cx, 110);


  

  let productPriceUnit = document.getElementById("productPriceUnit").value
  if(productPriceUnitS!=''){
    ctx.font = "bold 28px  'Arial'  ";
    ctx.fillStyle = "black";
    productPriceUnit = ' /' + productPriceUnit
    ctx.fillText(productPriceUnit, cx + xn   , 110);
  }


  


   //金额符号¥

  ctx.fillStyle = "black";
  ctx.font = "bold 50px 'Arial' "; // 小一号字体
  const priceTag = "¥";
  let priceTagX=cx - xn
  ctx.fillText(priceTag, priceTagX, 90);
   

 //保存输入内容
saveProductValueToLocal();
  
  
  // 画完自动发送
  sendimg();

}

//保存输入内容
function saveProductValueToLocal(){
  const EPDName = bleDevice.name;
  const productName = document.getElementById("productName").value;
  const productPrice =  document.getElementById("productPrice").value;
  const productPriceUnit = document.getElementById("productPriceUnit").value;

  let data = {
    productName: productName,
    productPrice:productPrice,
    productPriceUnit:productPriceUnit
  };

  localStorage.setItem(EPDName, JSON.stringify(data));
}


function getProductValueFromLocal() {
  const EPDName = bleDevice.name;
  let jsonStr = localStorage.getItem(EPDName);
  if (!jsonStr) return "";
  try {
    let data = JSON.parse(jsonStr);
    document.getElementById("productName").value = data.productName;
    document.getElementById("productPrice").value = data.productPrice;
    document.getElementById("productPriceUnit").value = data.productPriceUnit;
    
  } catch (e) {
    return "";
  }

}




function updateButtonStatus() {
  const connected = gattServer != null && gattServer.connected;
  const status = connected ? null : 'disabled';
  document.getElementById("reconnectbutton").disabled = (gattServer == null || gattServer.connected) ? 'disabled' : null;
  document.getElementById("sendcmdbutton").disabled = status;
  document.getElementById("calendarmodebutton").disabled = status;
  document.getElementById("clockmodebutton").disabled = status;
  document.getElementById("clearscreenbutton").disabled = status;
  document.getElementById("sendimgbutton").disabled = status;
  document.getElementById("setDriverbutton").disabled = status;
}

function disconnect() {
  updateButtonStatus();
  resetVariables();
  addLog('已断开连接.');
  document.getElementById("connectbutton").innerHTML = '连接';
}

async function preConnect() {
  if (gattServer != null && gattServer.connected) {
    if (bleDevice != null && bleDevice.gatt.connected) {
      bleDevice.gatt.disconnect();
    }
  }
  else {
    reconnectTrys = 0;
    try {
      bleDevice = await navigator.bluetooth.requestDevice({
        filters: [
          { services: ['62750001-d828-918d-fb46-b6c11c675aec'] }
        ]
      });
    } catch (e) {
      console.error(e);
      if (e.message) addLog(e.message);
      addLog("请检查蓝牙是否已开启，且使用的浏览器支持蓝牙！建议使用以下浏览器：");
      addLog("• 电脑: Chrome/Edge");
      addLog("• Android: Chrome/Edge");
      addLog("• iOS: Bluefy 浏览器");
      return;
    }

    await bleDevice.addEventListener('gattserverdisconnected', disconnect);
    try {
      await connect();
    } catch (e) {
      await handleError(e);
    }
  }
}

async function reConnect() {
  reconnectTrys = 0;
  if (bleDevice != null && bleDevice.gatt.connected)
    bleDevice.gatt.disconnect();
  resetVariables();
  addLog("正在重连");
  setTimeout(async function () { await connect(); }, 300);
}

async function connect() {
  if (epdCharacteristic == null && bleDevice != null) {
    addLog("正在连接: " + bleDevice.name);

    gattServer = await bleDevice.gatt.connect();
    addLog('  找到 GATT Server');

    epdService = await gattServer.getPrimaryService('62750001-d828-918d-fb46-b6c11c675aec');
    addLog('  找到 EPD Service');

    epdCharacteristic = await epdService.getCharacteristic('62750002-d828-918d-fb46-b6c11c675aec');
    addLog('  找到 Characteristic');



    await epdCharacteristic.startNotifications();





    epdCharacteristic.addEventListener('characteristicvaluechanged', (event) => {
      addLog(`<span class="action">⇓ 收到数据：</span> ${bytes2hex(event.target.value.buffer)}`);
      //document.getElementById("epdpins").value = bytes2hex(event.target.value.buffer.slice(0, 7));
      //document.getElementById("epddriver").value = bytes2hex(event.target.value.buffer.slice(7, 8));

      filterDitheringOptions();


      getProductValueFromLocal();

    });

    await write(EpdCmd.INIT);



    document.getElementById("connectbutton").innerHTML = '断开';
    updateButtonStatus();
  }
}

function setStatus(statusText) {
  document.getElementById("status").innerHTML = statusText;
}

function addLog(logTXT) {
  const log = document.getElementById("log");
  const now = new Date();
  const time = String(now.getHours()).padStart(2, '0') + ":" +
         String(now.getMinutes()).padStart(2, '0') + ":" +
         String(now.getSeconds()).padStart(2, '0') + " ";
  log.innerHTML += '<span class="time">' + time + '</span>' + logTXT + '<br>';
  log.scrollTop = log.scrollHeight;
  while ((log.innerHTML.match(/<br>/g) || []).length > 20) {
    var logs_br_position = log.innerHTML.search("<br>");
    log.innerHTML = log.innerHTML.substring(logs_br_position + 4);
    log.scrollTop = log.scrollHeight;
  }
}

function clearLog() {
  document.getElementById("log").innerHTML = '';
}

function hex2bytes(hex) {
  for (var bytes = [], c = 0; c < hex.length; c += 2)
    bytes.push(parseInt(hex.substr(c, 2), 16));
  return new Uint8Array(bytes);
}

function bytes2hex(data) {
  return new Uint8Array(data).reduce(
    function (memo, i) {
      return memo + ("0" + i.toString(16)).slice(-2);
    }, "");
}

function intToHex(intIn) {
  let stringOut = ("0000" + intIn.toString(16)).substr(-4)
  return stringOut.substring(2, 4) + stringOut.substring(0, 2);
}

async function update_image() {
  let image = new Image();;
  const image_file = document.getElementById('image_file');
  if (image_file.files.length > 0) {
    const file = image_file.files[0];
    image.src = URL.createObjectURL(file);
  } else {
    image.src = document.getElementById('demo-img').src;
  }

  image.onload = function(event) {
    URL.revokeObjectURL(this.src);
    ctx.drawImage(image, 0, 0, image.width, image.height, 0, 0, canvas.width, canvas.height);
    convert_dithering()
  }
}

function clear_canvas() {
  if(confirm('确认清除画布内容?')) {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
}

function convert_dithering() {
  const mode = document.getElementById('dithering').value;
  if (mode === '') return;

  if (mode.startsWith('bwr')) {
    ditheringCanvasByPalette(canvas, bwrPalette, mode);
  } else {
    dithering(ctx, canvas.width, canvas.height, parseInt(document.getElementById('threshold').value), mode);
  }
}

function filterDitheringOptions() {
  const driver = document.getElementById('epddriver').value;
  const dithering = document.getElementById('dithering');
  for (let optgroup of dithering.getElementsByTagName('optgroup')) {
    const drivers = optgroup.getAttribute('data-driver').split('|');
    const show = drivers.includes(driver);
    //for (option of optgroup.getElementsByTagName('option')) {
    //  if (show)
    //    option.removeAttribute('disabled');
    //  else
    //    option.setAttribute('disabled', 'disabled');
    //}
  }
  //dithering.value = '';
}




function checkDebugMode() {
  const link = document.getElementById('debug-toggle');
  const urlParams = new URLSearchParams(window.location.search);
  const debugMode = urlParams.get('debug');
  
  if (debugMode === 'true') {
      document.body.classList.add('debug-mode');
      link.innerHTML = '正常模式';
      link.setAttribute('href', window.location.pathname);
      addLog("注意：开发模式功能已开启！不懂请不要随意修改，否则后果自负！1111");
  } else {
      document.body.classList.remove('debug-mode');
      link.innerHTML = '开发模式';
      link.setAttribute('href', window.location.pathname + '?debug=true');
  }
}

function checkPrice(input) {
  // 只保留 数字 和 1个小数点
  let value = input.value.replace(/[^\d.]/g, '');
  
  // 只允许一个小数点
  const dotIndex = value.indexOf('.');
  if (dotIndex !== -1) {
    value = value.slice(0, dotIndex + 1) + value.slice(dotIndex + 1).replace(/\./g, '');
    
    // 限制小数最多2位
    if (value.length > dotIndex + 3) {
      value = value.slice(0, dotIndex + 3);
    }
  }

  // 限制不能 >10
  if (parseFloat(value) > 9999.99) {
    value = '9999.99';
  }

  input.value = value;
}

document.body.onload = () => {
  canvas = document.getElementById('canvas');
  ctx = canvas.getContext("2d");

  updateButtonStatus();
  update_image();
  filterDitheringOptions();

  checkDebugMode();
}

function productPriceUnitSelect(){
  productPriceUnitValue = document.getElementById('productPriceUnitS').value;
  document.getElementById('productPriceUnit').value = productPriceUnitValue;
}