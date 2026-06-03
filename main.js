import { Geolocation } from '@capacitor/geolocation';
import { App } from '@capacitor/app';
import { LocalNotifications } from '@capacitor/local-notifications';
import { io } from 'socket.io-client';

// UI Elements
const elServerUrl = document.getElementById('serverUrl');
const elCallsign = document.getElementById('callsign');
const elInterval = document.getElementById('interval');
const btnToggleTx = document.getElementById('btnToggleTx');
const statusIndicator = document.getElementById('status-indicator');

const valLat = document.getElementById('valLat');
const valLon = document.getElementById('valLon');
const valSpeed = document.getElementById('valSpeed');
const valTime = document.getElementById('valTime');

const chatWindow = document.getElementById('chatWindow');
const msgTarget = document.getElementById('msgTarget');
const msgText = document.getElementById('msgText');
const btnSendMsg = document.getElementById('btnSendMsg');

// State
let isTxActive = false;
let socket = null;
let txIntervalId = null;
let watchId = null;
let lastLat = null;
let lastLon = null;
let lastSpeed = 0;
let lastAlt = 0;

// Setup Background Mode if available (Cordova Plugin)
document.addEventListener('deviceready', () => {
  if (window.cordova && window.cordova.plugins && window.cordova.plugins.backgroundMode) {
    const bgMode = window.cordova.plugins.backgroundMode;
    bgMode.setDefaults({
      title: 'APRS TX Aktif',
      text: 'Arka planda konum gönderiliyor...',
      icon: 'icon',
      color: 'F14F4D',
      resume: true,
      hidden: false,
      bigText: true
    });
    bgMode.on('enable', () => {
      // bgMode.disableWebViewOptimizations(); // Crashes Capacitor 6: NullPointerException in CordovaWebViewEngine
      console.log('Background mode aktif edildi.');
    });
  }
}, false);

// Initialize
async function init() {
  // Load saved preferences
  elServerUrl.value = localStorage.getItem('serverUrl') || 'https://aprsrx.sdnnet.com.tr';
  elCallsign.value = localStorage.getItem('callsign') || '';
  elInterval.value = localStorage.getItem('interval') || '15';

  // Request permissions safely
  try {
    await Geolocation.requestPermissions();
    await LocalNotifications.requestPermissions();
    
    // Android için bildirim kanalı (Android 8.0+ zorunlu)
    if (window.Capacitor && window.Capacitor.getPlatform() === 'android') {
      await LocalNotifications.createChannel({
        id: 'aprs-msg-channel-max',
        name: 'APRS Mesajları',
        description: 'Gelen APRS mesaj bildirimleri',
        importance: 5, // Yüksek öncelik
        visibility: 1
      });
    }
  } catch (e) {
    console.warn('İzinler alınırken hata oluştu:', e);
  }
}

// Socket Connection
function connectSocket() {
  if (socket) {
    socket.disconnect();
  }
  
  const url = elServerUrl.value.trim();
  const callsign = elCallsign.value.trim().toUpperCase();
  
  if (!url || !callsign) {
    alert("Lütfen Sunucu URL ve Çağrı İşareti girin!");
    return false;
  }
  
  // Save preferences
  localStorage.setItem('serverUrl', url);
  localStorage.setItem('callsign', callsign);
  localStorage.setItem('interval', elInterval.value);

  addLog(`Bağlanılıyor: ${url}`, 'msg-sys');
  socket = io(url, { reconnection: true });

  socket.on('connect', () => {
    statusIndicator.textContent = 'ONLINE';
    statusIndicator.className = 'status-online';
    addLog('Sunucuya bağlanıldı.', 'msg-sys');
  });

  socket.on('disconnect', () => {
    if (isTxActive) {
      statusIndicator.textContent = 'BAĞLANTI KOPTU';
      statusIndicator.className = 'status-offline';
    }
  });

  socket.on('aprs_packet', (packet) => {
    // Check if this packet is for us
    const target = (packet.addresse || '').trim();
    const myCall = elCallsign.value.trim().toUpperCase().split('-')[0];
    
    if (packet.format === 'message' && target.startsWith(myCall)) {
      const sender = packet.from || 'Bilinmeyen';
      const text = packet.message_text || '';
      addLog(`${text}`, 'msg-in', sender);
      
      // Bildirim gönder
      LocalNotifications.schedule({
        notifications: [
          {
            title: `Yeni Mesaj: ${sender}`,
            body: text,
            id: Math.floor(Math.random() * 100000),
            channelId: 'aprs-msg-channel-max'
          }
        ]
      }).catch(e => console.error("Notification error:", e));
    }
  });
  
  return true;
}

// Start/Stop Logic
async function toggleTx() {
  if (!isTxActive) {
    if (!connectSocket()) return;
    
    try {
      const perm = await Geolocation.checkPermissions();
      if (perm.location !== 'granted') {
        const req = await Geolocation.requestPermissions();
        if (req.location !== 'granted') {
          alert("Konum izni olmadan TX başlatılamaz!");
          if (socket) socket.disconnect();
          return;
        }
      }
    } catch (e) {
      console.warn("İzin kontrolü hatası:", e);
    }
    
    isTxActive = true;
    btnToggleTx.textContent = 'TX Durdur';
    btnToggleTx.classList.add('active');
    statusIndicator.textContent = 'TX AKTİF';
    statusIndicator.className = 'status-tx';
    
    if (window.cordova && window.cordova.plugins && window.cordova.plugins.backgroundMode) {
      window.cordova.plugins.backgroundMode.enable();
    }
    
    startTracking();
  } else {
    isTxActive = false;
    btnToggleTx.textContent = 'TX Başlat';
    btnToggleTx.classList.remove('active');
    statusIndicator.textContent = 'OFFLINE';
    statusIndicator.className = 'status-offline';
    
    if (window.cordova && window.cordova.plugins && window.cordova.plugins.backgroundMode) {
      window.cordova.plugins.backgroundMode.disable();
    }
    
    stopTracking();
    if (socket) socket.disconnect();
    addLog('TX Durduruldu.', 'msg-sys');
  }
}

async function startTracking() {
  // Start Watch
  watchId = await Geolocation.watchPosition({
    enableHighAccuracy: true,
    timeout: 10000,
    maximumAge: 0
  }, (pos, err) => {
    if (pos) {
      lastLat = pos.coords.latitude;
      lastLon = pos.coords.longitude;
      lastSpeed = pos.coords.speed || 0;
      lastAlt = pos.coords.altitude || 0;
      
      valLat.textContent = lastLat.toFixed(5);
      valLon.textContent = lastLon.toFixed(5);
      valSpeed.textContent = lastSpeed.toFixed(1);
      
      const now = new Date();
      valTime.textContent = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
    }
  });

  // Start Interval for sending
  const intervalMs = parseInt(elInterval.value || 15) * 1000;
  txIntervalId = setInterval(sendLocation, intervalMs);
  
  // Send first location immediately
  sendLocation();
}

function stopTracking() {
  if (watchId != null) {
    Geolocation.clearWatch({ id: watchId });
    watchId = null;
  }
  if (txIntervalId) {
    clearInterval(txIntervalId);
    txIntervalId = null;
  }
}

function sendLocation() {
  if (!isTxActive || !socket || !lastLat || !lastLon) return;
  
  const callsign = elCallsign.value.trim().toUpperCase();
  
  const data = {
    callsign: callsign,
    lat: lastLat,
    lon: lastLon,
    speed: lastSpeed,
    alt: lastAlt
  };
  
  socket.emit('private_location', data);
  
  // UI Güncelleme: Konum değişmese bile gönderim yapıldığını göster
  const now = new Date();
  valTime.textContent = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
  
  // Gönderim yapıldığını belli etmek için TX yazısını anlık kırp (Blink efekti)
  statusIndicator.style.opacity = '0.3';
  setTimeout(() => {
    statusIndicator.style.opacity = '1';
  }, 200);
}

// Messaging Logic
function sendMessage() {
  if (!socket || !socket.connected) {
    alert("Önce TX başlatarak sunucuya bağlanmalısınız!");
    return;
  }
  
  const target = msgTarget.value.trim().toUpperCase();
  const text = msgText.value.trim();
  
  if (!target || !text) return;
  
  const callsign = elCallsign.value.trim().toUpperCase();
  
  socket.emit('send_message', {
    callsign: callsign,
    target: target,
    message: text
  });
  
  addLog(text, 'msg-out', 'Siz');
  msgText.value = '';
}

function addLog(text, typeClass, sender = null) {
  const el = document.createElement('div');
  el.className = `chat-msg ${typeClass}`;
  
  if (sender && typeClass !== 'msg-sys') {
    const header = document.createElement('div');
    header.className = 'msg-header';
    header.textContent = sender;
    el.appendChild(header);
  }
  
  const content = document.createElement('span');
  content.textContent = text;
  el.appendChild(content);
  
  chatWindow.appendChild(el);
  chatWindow.scrollTop = chatWindow.scrollHeight;
}

// Event Listeners
btnToggleTx.addEventListener('click', toggleTx);
btnSendMsg.addEventListener('click', sendMessage);

msgText.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') sendMessage();
});

elInterval.addEventListener('change', () => {
  localStorage.setItem('interval', elInterval.value);
  if (isTxActive && txIntervalId) {
    clearInterval(txIntervalId);
    const intervalMs = parseInt(elInterval.value || 15) * 1000;
    txIntervalId = setInterval(sendLocation, intervalMs);
    console.log(`TX interval güncellendi: ${intervalMs}ms`);
  }
});

// Run Init
init();
