require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Upload de arquivos (para futuro envio de mídia)
const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 50 * 1024 * 1024 } // até 50MB
});

// Sessões ativas (cache de clients WhatsApp)
const clients = {};

// --- AGENDADOR JSON ---

const agendamentosPath = path.join(__dirname, 'agendador.json');

// Carrega lista de agendamentos do arquivo JSON
function carregarAgendamentos() {
  if (!fs.existsSync(agendamentosPath)) return [];
  try {
    const data = fs.readFileSync(agendamentosPath, 'utf8');
    return JSON.parse(data);
  } catch {
    return [];
  }
}

// Salva lista de agendamentos no arquivo JSON
function salvarAgendamentos(agendamentos) {
  fs.writeFileSync(agendamentosPath, JSON.stringify(agendamentos, null, 2));
}

// Emite status da sessão para frontend via socket.io
function emitirStatus(sessao, status, qr = null) {
  io.emit('statusSessao', { sessao, status, qr });
}

// Inicializa sessão de teste automática
startSession('sessao-teste');

// Função para iniciar uma sessão WhatsApp
function startSession(sessionName) {
  if (clients[sessionName]) {
    return { error: 'Sessão já iniciada' };
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: sessionName }),
    puppeteer: { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] }
  });

  client.on('qr', qr => {
    console.log(`QR para sessão ${sessionName}:`);
    qrcode.generate(qr, { small: true });
    if (clients[sessionName]) clients[sessionName].qr = qr;
    emitirStatus(sessionName, 'Aguardando leitura do QR Code', qr);
  });

  client.on('ready', () => {
    console.log(`✅ Sessão ${sessionName} pronta`);
    clients[sessionName].status = 'Conectado';
    emitirStatus(sessionName, 'Conectado');
  });

  client.on('authenticated', () => {
    console.log(`🔐 Sessão ${sessionName} autenticada`);
    emitirStatus(sessionName, 'Autenticado');
  });

  client.on('disconnected', () => {
    console.log(`⚠️ Sessão ${sessionName} desconectada`);
    clients[sessionName].status = 'Desconectado';
    emitirStatus(sessionName, 'Desconectado');
  });

  client.initialize();

  clients[sessionName] = {
    client,
    status: 'Inicializando',
    qr: null
  };

  emitirStatus(sessionName, 'Inicializando');

  return { success: true };
}

// ------------------- ROTAS -------------------- //

// Listar sessões
app.get('/api/sessoes', (req, res) => {
  const sessoes = Object.entries(clients).map(([nome, dados]) => ({
    nome,
    status: dados.status,
    qr: dados.qr
  }));
  res.json(sessoes);
});

// Iniciar nova sessão
app.post('/api/sessoes/:nome/iniciar', (req, res) => {
  const { nome } = req.params;
  if (clients[nome]) return res.status(400).json({ error: 'Sessão já iniciada' });
  const resultado = startSession(nome);
  if (resultado.error) return res.status(400).json(resultado);
  res.json({ success: true });
});

// Enviar mensagem de texto simples
app.post('/api/sessoes/:nome/enviar', async (req, res) => {
  const { nome } = req.params;
  const { numero, mensagem } = req.body;
  if (!clients[nome]) return res.status(404).json({ error: 'Sessão não encontrada' });

  try {
    const chatId = numero.includes('@c.us') || numero.includes('@g.us') ? numero : `${numero}@c.us`;
    await clients[nome].client.sendMessage(chatId, mensagem);
    res.json({ success: true });
  } catch (err) {
    console.error('Erro ao enviar mensagem:', err);
    res.status(500).json({ error: err.message });
  }
});

// Enviar mensagem com mídia (upload)
app.post('/api/sessoes/:nome/enviar-midia', upload.single('arquivo'), async (req, res) => {
  const { nome } = req.params;
  const { numero, mensagem } = req.body;
  const arquivo = req.file;

  if (!clients[nome]) return res.status(404).json({ error: 'Sessão não encontrada' });
  if (!arquivo) return res.status(400).json({ error: 'Arquivo ausente' });

  try {
    const chatId = numero.includes('@c.us') || numero.includes('@g.us') ? numero : `${numero}@c.us`;
    const filePath = path.join(__dirname, arquivo.path);
    const mimeType = arquivo.mimetype;
    const base64 = fs.readFileSync(filePath, { encoding: 'base64' });

    const media = new MessageMedia(mimeType, base64, arquivo.originalname);

    await clients[nome].client.sendMessage(chatId, media, {
      caption: mensagem || ''
    });

    fs.unlinkSync(filePath); // apaga o arquivo temporário

    res.json({ success: true });
  } catch (err) {
    console.error('Erro ao enviar mídia:', err);
    res.status(500).json({ error: 'Erro ao enviar mídia' });
  }
});

// Obter QR code via API
app.get('/api/sessoes/:nome/qr', (req, res) => {
  const nome = req.params.nome;
  if (!clients[nome]) return res.status(404).json({ error: 'Sessão não encontrada' });
  if (!clients[nome].qr) return res.status(404).json({ error: 'QR code indisponível' });
  res.json({ qr: clients[nome].qr });
});

// Grupos de mensagens (categoria / preview)
app.get('/api/mensagens', (req, res) => {
  const mensagensDir = path.join(__dirname, 'public', 'mensagens');
  fs.readdir(mensagensDir, (err, files) => {
    if (err) return res.status(500).json({ error: 'Erro ao ler pasta mensagens' });

    const categorias = files
      .filter(file => file.endsWith('.json'))
      .map(file => file.replace('.json', ''));

    res.json(categorias);
  });
});

// Obter conteúdo de uma categoria de mensagens (ex: vagas.json)
app.get('/api/mensagens/:categoria', (req, res) => {
  const nome = req.params.categoria;
  const categoria = carregarCategoria(nome);

  if (!categoria || (!categoria.mensagens && !categoria.variaveis)) {
    return res.status(404).json({ error: 'Categoria não encontrada ou inválida' });
  }

  res.json(categoria);
})

// Listar grupos e contatos de uma sessão
app.get('/api/sessoes/:nome/chats', async (req, res) => {
  const { nome } = req.params;
  if (!clients[nome]) return res.status(404).json({ error: 'Sessão não encontrada' });

  try {
    const chats = await clients[nome].client.getChats();
    const lista = chats.map(chat => ({
      id: chat.id._serialized,
      nome: chat.name || chat.formattedTitle || chat.formattedName || 'Desconhecido',
      isGroup: chat.isGroup
    }));
    res.json(lista);
  } catch (err) {
    res.status(500).json({ error: 'Erro ao listar chats', details: err.message });
  }
});

// Função auxiliar: carrega o JSON de uma categoria
function carregarCategoria(nome) {
  const filePath = path.join(__dirname, 'public', 'mensagens', `${nome}.json`);

  if (!fs.existsSync(filePath)) {
    console.error('Arquivo não encontrado:', filePath);
    return { mensagens: [], variaveis: {} };
  }

  try {
    const conteudo = fs.readFileSync(filePath, 'utf-8');
    const json = JSON.parse(conteudo);
    return {
      mensagens: json.mensagens || [],
      variaveis: json.variaveis || {}
    };
  } catch (err) {
    console.error('Erro ao ler JSON:', err.message);
    return { mensagens: [], variaveis: {} };
  }
}

// Função auxiliar: sorteia mensagem
function sortearMensagem(lista) {
  if (!lista || lista.length === 0) return '';
  const index = Math.floor(Math.random() * lista.length);
  return lista[index];
}

// Função auxiliar: substitui variáveis na mensagem
function preencherVariaveis(msg, variaveis = {}) {
  const agora = new Date();
  const dataFormatada = agora.toLocaleDateString('pt-BR');

  const padrao = {
    data_hoje: dataFormatada,
    quantidade: variaveis.quantidade || Math.floor(Math.random() * (250 - 40 + 1)) + 40,
    url_site: variaveis.url_site || 'https://seusite.com',
    ...variaveis
  };

  return msg.replace(/{{(.*?)}}/g, (_, variavel) => padrao[variavel.trim()] || '');
}

// --- ROTAS DO AGENDAMENTO --- //

// Criar agendamento
app.post('/api/agendamentos', (req, res) => {
  const { sessao, destino, mensagem, enviarEm, tipoAgendamento, intervaloDias, categoriaMensagem } = req.body;

  // Validação de obrigatórios mínimos
  if (!sessao || !destino || !tipoAgendamento || !enviarEm) {
    return res.status(400).json({ error: 'Campos obrigatórios: sessao, destino, tipoAgendamento (agendamento), enviarEm' });
  }

  // Validação de recorrência
  if (tipoAgendamento === 'recorrente' && (!intervaloDias || isNaN(intervaloDias))) {
    return res.status(400).json({ error: 'Para agendamento recorrente, intervaloDias deve ser um número válido' });
  }

  const agendamentos = carregarAgendamentos();

  const novo = {
    id: Date.now().toString(),
    sessao,
    destino: destino.includes('@c.us') || destino.includes('@g.us') ? destino : destino,
    categoria: categoriaMensagem || null, // Aceita null ou vazio
    tipoAgendamento,
    intervaloDias: tipoAgendamento === 'recorrente' ? Number(intervaloDias) : null,
    enviarEm,
    ultimoEnvio: null,
    mensagem: mensagem || '',
    midia: null,
    enviado: false
  };

  agendamentos.push(novo);
  salvarAgendamentos(agendamentos);
  res.json({ success: true, agendamento: novo });
});


// Listar todos agendamentos
app.get('/api/agendamentos', (req, res) => {
  const agendamentos = carregarAgendamentos();
  res.json(agendamentos);
});

// Obter agendamento pelo id
app.get('/api/agendamentos/:id', (req, res) => {
  const { id } = req.params;
  const agendamentos = carregarAgendamentos();
  const agendamento = agendamentos.find(a => a.id === id);

  if (!agendamento) {
    return res.status(404).json({ error: 'Agendamento não encontrado' });
  }

  res.json(agendamento);
});

// Atualizar agendamento pelo id
app.put('/api/agendamentos/:id', (req, res) => {
  const { id } = req.params;
  const { sessao, destino, mensagem, enviarEm, tipoAgendamento, intervaloDias, categoriaMensagem } = req.body;

  const agendamentos = carregarAgendamentos();
  const index = agendamentos.findIndex(a => a.id === id);

  if (index === -1) {
    return res.status(404).json({ error: 'Agendamento não encontrado' });
  }

  if (!sessao || !destino || !categoriaMensagem || !tipoAgendamento || !enviarEm) {
    return res.status(400).json({ error: 'Campos obrigatórios: sessao, destino, categoriaMensagem, tipoAgendamento, enviarEm' });
  }

  if (tipoAgendamento === 'recorrente' && (!intervaloDias || isNaN(intervaloDias))) {
    return res.status(400).json({ error: 'Para agendamento recorrente, intervaloDias deve ser um número válido' });
  }

  agendamentos[index] = {
    ...agendamentos[index],
    sessao,
    destino: destino.includes('@c.us') || destino.includes('@g.us') ? destino : destino,
    categoriaMensagem,
    tipoAgendamento,
    intervaloDias: tipoAgendamento === 'recorrente' ? Number(intervaloDias) : null,
    enviarEm,
    mensagem: mensagem || '',
    // Mantém enviado e ultimoEnvio como estão
  };

  salvarAgendamentos(agendamentos);

  res.json({ success: true, agendamento: agendamentos[index] });
});

// Deletar agendamento pelo id
app.delete('/api/agendamentos/:id', (req, res) => {
  const { id } = req.params;
  let agendamentos = carregarAgendamentos();

  const index = agendamentos.findIndex(a => a.id === id);

  if (index === -1) {
    return res.status(404).json({ error: 'Agendamento não encontrado' });
  }

  agendamentos.splice(index, 1);
  salvarAgendamentos(agendamentos);

  res.json({ success: true, message: 'Agendamento removido' });
});

// ROTA: GET /api/logs
app.get('/api/logs', (req, res) => {
  const logDir = path.join(__dirname, 'logs', 'log-envios');

  fs.readdir(logDir, (err, files) => {
    if (err) {
      return res.status(500).json({ error: 'Erro ao ler diretório de logs' });
    }

    const logFiles = files.filter(f => f.endsWith('.log'));

    let allLogs = [];

    // Lê todos os arquivos de log (limite opcional para performance)
    Promise.all(
      logFiles.map(file => {
        const filePath = path.join(logDir, file);
        return fs.promises.readFile(filePath, 'utf8')
          .then(content => {
            allLogs.push({ file, content });
          });
      })
    )
    .then(() => {
      res.json(allLogs);
    })
    .catch(err => {
      console.error(err);
      res.status(500).json({ error: 'Erro ao ler arquivos de log' });
    });
  });
});

// Fornece os agendamentos reais como eventos para o FullCalendar
app.get('/api/fullcalendar', (req, res) => {
  const agendamentos = carregarAgendamentos();

  const eventos = agendamentos.map(ag => ({
    id: ag.id,
    title: ag.mensagem
      ? ag.mensagem.slice(0, 40) + (ag.mensagem.length > 40 ? '...' : '')
      : `Mensagem agendada`,
    start: ag.enviarEm,
    allDay: false,

    // Adiciona o restante dos dados como extendedProps
    sessao: ag.sessao,
    destino: ag.destino,
    mensagem: ag.mensagem,
    enviarEm: ag.enviarEm
  }));

  res.json(eventos);
});

// Processar agendamentos a cada minuto
async function processarAgendamentos() {
  const agendamentos = carregarAgendamentos();
  const agora = new Date();

  let mudou = false;

  for (const ag of agendamentos) {
    const horaEnvio = new Date(ag.enviarEm);
    if (horaEnvio <= agora) {
      const clientObj = clients[ag.sessao];
      if (!clientObj) {
        console.log(`Sessão ${ag.sessao} não encontrada para enviar agendamento ${ag.id}`);
        continue;
      }

      try {
        let chatId = ag.destino;
        if (!chatId.includes('@c.us') && !chatId.includes('@g.us')) {
          chatId = `${chatId}@c.us`;
        }

        let mensagemFinal = ag.mensagem;

        // Se mensagem estiver vazia, sortear do JSON da categoria
        if (!mensagemFinal && ag.categoria) {
          const categoria = carregarCategoria(ag.categoria);
		  const sorteada = sortearMensagem(categoria.mensagens);
		  mensagemFinal = preencherVariaveis(sorteada, categoria.variaveis);
        }

        // Envio da mensagem
        await clientObj.client.sendMessage(chatId, mensagemFinal);
        console.log(`✅ Mensagem agendada enviada para ${chatId} na sessão ${ag.sessao}`);

        if (ag.tipoAgendamento === 'unico') {
          ag.enviado = true;
        } else if (ag.tipoAgendamento === 'recorrente') {
          ag.ultimoEnvio = agora.toISOString();
          const proximo = new Date(ag.enviarEm);
          proximo.setDate(proximo.getDate() + Number(ag.intervaloDias || 1));
          ag.enviarEm = proximo.toISOString();
        }

        mudou = true;
      } catch (err) {
        console.error(`Erro ao enviar agendamento ${ag.id}:`, err.message);
      }
    }
  }

  if (mudou) {
    salvarAgendamentos(agendamentos);
  }
}

// Intervalo para rodar o agendador a cada 60 segundos
setInterval(processarAgendamentos, 60 * 1000);

// Socket.IO
io.on('connection', (socket) => {
  console.log('⚡ Frontend conectado via socket');
});

// Start server
server.listen(PORT, () => {
  console.log(`🚀 Servidor rodando: http://localhost:${PORT}`);
});
