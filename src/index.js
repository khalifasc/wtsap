const { Client, LocalAuth } = require('whatsapp-web.js');
const fs = require('fs');
const qrcode = require('qrcode-terminal');
const path = require('path');
const { enviarMensagensAgendadas } = require('../utils/scheduler');

const clientes = {}; // sessões ativas

function startBotSession(nomeSessao) {
  if (clientes[nomeSessao]) {
    console.log(`⚠️ Sessão '${nomeSessao}' já está ativa.`);
    return clientes[nomeSessao];
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: nomeSessao }),
    puppeteer: {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    }
  });

  client.on('qr', (qr) => {
    console.log(`📱 [${nomeSessao}] Escaneie o QR code abaixo:`);
    qrcode.generate(qr, { small: true });
  });

  client.on('ready', () => {
    console.log(`✅ [${nomeSessao}] Bot pronto e conectado!`);
    enviarMensagensAgendadas(client, nomeSessao);
  });

  client.on('authenticated', () => {
    console.log(`🔐 [${nomeSessao}] Autenticado com sucesso`);
  });

  client.on('auth_failure', () => {
    console.error(`❌ [${nomeSessao}] Falha na autenticação. Escaneie o QR novamente.`);
  });

  client.on('disconnected', (reason) => {
    console.log(`⚠️ [${nomeSessao}] Desconectado: ${reason}`);
    delete clientes[nomeSessao];
  });

  client.initialize();
  clientes[nomeSessao] = client;

  return client;
}

function getClient(nomeSessao) {
  return clientes[nomeSessao] || null;
}

module.exports = {
  startBotSession,
  getClient,
};
