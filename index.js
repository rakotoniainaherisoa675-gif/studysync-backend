const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const prisma = new PrismaClient();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { 
    origin: [
      "http://localhost:4173",                     // Pour le PC en mode preview
      "http://192.168.137.1:4173",                 // Pour l'IP locale en mode preview
      "https://tandy-reclinate-princely.ngrok-free.dev" // 👈 INDISPENSABLE pour l'iPhone via ngrok
    ],
    methods: ["GET", "POST"]
  }
});

const fs = require('fs');

const multer = require('multer');
const path = require('path');

const { ExpressPeerServer } = require('peer');
const peerServer = ExpressPeerServer(server, { debug: true, path: '/' });
app.use('/peerjs', peerServer);

const JWT_SECRET = "ta_cle_secrete_pour_la_soutenance";

app.use(cors({
  origin: [
    "http://localhost:4173", 
    "http://192.168.137.1:4173", 
    "https://tandy-reclinate-princely.ngrok-free.dev"
  ]
}));
app.use(express.json());
app.use('/uploads', express.static('uploads', {
  setHeaders: (res, path) => {
    res.setHeader('Content-Disposition', 'attachemnt');
  },
}));

io.on('connection', (socket) => {
  console.log('Un étudiant est connecté au chat 🔌');

  socket.broadcast.emit('user_connected', {
    message: "Un nouvel étudiant vient de se connecter ! 🎓"
  });

    socket.on('join_dashboard', (uId) => {
      socket.join(`user-${uId}`);
      console.log(`Ligne directe activée pour l'étudiant : ${uId}`);
  });

  socket.on('join_session', (sessionId) => {
    socket.join(sessionId.toString());
    console.log(`Utilisateur a rejoint la session : ${sessionId}`);
  });

  socket.on('leave_session', (sessionId) => {
    socket.leave(sessionId.toString());
    console.log(`Utilisateur a réduit/fermé le chat : ${sessionId}`);
  });

  socket.on('send_message', async (data) => {
    try {
      const sId = data.sessionId.toString();
      const uId = parseInt(data.userId);
      const clients = io.sockets.adapter.rooms.get(sId);
      const isPartnerPresent = clients && clients.size > 1;
      const sender = await prisma.user.findUnique({
        where: { id: uId },
        select: { photoUrl: true }
      });
      const savedMsg = await prisma.message.create({
        data: {
          text: data.text,
          userName: data.userName,
          time: data.time,
          sessionId: parseInt(data.sessionId),
          userId: uId,
          fileUrl: data.fileUrl || null,
          fileName: data.fileName || null,
          isRead: isPartnerPresent 
        }
      });

      io.to(sId).emit('receive_message', {
        ...savedMsg,
        photoUrl: sender?.photoUrl
      });

      console.log(`Message envoyé. Nike : ${isPartnerPresent ? 'Bleu (2)' : 'Gris (1)'}`);
    } catch (e) {
      console.error("Erreur Prisma:", e);
    }
  });


  socket.on("mark_as_read", (data) => {
    const sId = data.sessionId.toString();
    io.to(sId).emit("messages_read_by_partner", {
      sessionId: sId,
      readerId: data.readerId
    });
  });

  socket.on("delete_message_signal", (data) => {
    io.to(data.sessionId.toString()).emit("message_deleted_sync", data.messageId);
  });

  socket.on('call-user', (data) => {
    socket.to(data.userToCall).emit('incoming-call', {
        from: data.from,
        signal: data.signal
    });
});

    socket.on("initiate_video_call", (data) => {
        // Au lieu de la session, on vise l'ID de l'utilisateur cible
        const targetRoom = `user-${data.targetUserId}`;
        io.to(targetRoom).emit("incoming_video_call", data);
    });


socket.on("decline_video_call", (data) => {
    socket.to(data.sessionId.toString()).emit("call_declined");
});

  socket.on('disconnect', () => {
    console.log('Utilisateur déconnecté');
  });
});


// --- AUTHENTIFICATION ---
app.post('/auth/signup', async (req, res) => {
  const { nom, email, password } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { nom, email, password: hashedPassword }
    });
    res.json({ message: "Compte créé !" });
  } catch (error) {
    res.status(400).json({ error: "Email déjà utilisé" });
  }
});

app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: "Identifiants invalides" });
  }
  const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '24h' });
  res.json({ token, userId: user.id, nom: user.nom });
});

// --- FUSION OPTION 3 : GÉNÉRATEUR ALGORITHMIQUE ---
app.post('/sessions/generate', async (req, res) => {
  const { matiere, dateExamen, userId } = req.body;
  const dateExam = new Date(dateExamen);

  try {
    // Algorithme : crée 3 sessions à J-7, J-3 et J-1 avant l'examen
    const delais = [7, 3, 1];
    const sessionsPromises = delais.map(async (jours) => {
      const dateSession = new Date(dateExam);
      dateSession.setDate(dateExam.getDate() - jours);
      dateSession.setHours(14, 0, 0); // Fixé à 14h

      return prisma.session.create({
        data: {
          titre: `Révision ${matiere} (Phase ${jours === 1 ? 'Finale' : 'Intensive'})`,
          dateDebut: dateSession,
          dateFin: new Date(dateSession.getTime() + 7200000), // Durée 2h
          userId: parseInt(userId),
          estPublique: true // FUSION OPTION 1 : Rendue publique pour l'entraide
        }
      });
    });

    await Promise.all(sessionsPromises);
    res.json({ message: "Planning généré avec succès !" });
  } catch (error) {
    res.status(500).json({ error: "Erreur lors de la génération automatique" });
  }
});

// --- FUSION OPTION 1 : VOIR LES SESSIONS COMMUNAUTAIRES ---
app.get('/sessions/community/:userId', async (req, res) => {
  const { userId } = req.params;
  try {
    const publicSessions = await prisma.session.findMany({
      where: {
        estPublique: true,
        NOT: { userId: parseInt(userId) } // Voir les sessions des AUTRES seulement
      },
      include: { user: { select: { nom: true } } }, // Récupérer le nom du créateur
      take: 10
    });
    res.json(publicSessions);
  } catch (error) {
    res.status(500).json({ error: "Erreur lors de la récupération communautaire" });
  }
});

// --- GESTION CLASSIQUE DES SESSIONS ---
app.post('/sessions', async (req, res) => {
  const { titre, dateDebut, dateFin, userId } = req.body;
  try {
    const newSession = await prisma.session.create({
      data: {
        titre,
        dateDebut: new Date(dateDebut),
        dateFin: new Date(dateFin),
        userId: parseInt(userId),
        estPublique: false
      },
    });
    res.json(newSession);
  } catch (error) {
    res.status(400).json({ error: "Erreur lors de la création" });
  }
});

app.get('/sessions/:userId', async (req, res) => {
  const { userId } = req.params;
  const sessions = await prisma.session.findMany({
    where: { userId: parseInt(userId) },
    orderBy: { dateDebut: 'asc' }
  });
  res.json(sessions);
});

app.post('/sessions/delete/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await prisma.session.delete({ where: { id: parseInt(id) } });
    res.json({ message: "Session supprimée" });
  } catch (error) {
    res.status(400).json({ error: "Erreur lors de la suppression" });
  }
});

// ROUTE : Envoyer une demande de participation (Action du bouton "Rejoindre")
app.post('/participations/join', async (req, res) => {
  const { sessionId, userId } = req.body;
  try {
    const participation = await prisma.participation.create({
      data: {
        sessionId: parseInt(sessionId),
        userId: parseInt(userId),
        status: "EN_ATTENTE"
      }
    });
    res.json(participation);
  } catch (error) {
    res.status(400).json({ error: "Vous avez déjà envoyé une demande pour cette session." });
  }
});

// ROUTE : Voir les demandes reçues pour mes sessions (Notifications)
app.get('/participations/requests/:userId', async (req, res) => {
  const { userId } = req.params;
  try {
    const requests = await prisma.participation.findMany({
      where: {
        session: { userId: parseInt(userId) },
        status: "EN_ATTENTE"
      },
      include: {
        user: { select: { nom: true } },
        session: { select: { titre: true } }
      }
    });
    res.json(requests);
  } catch (error) {
    res.status(500).json({ error: "Erreur lors de la récupération des demandes" });
  }
});


// ROUTE : Accepter ou Refuser une demande
app.post('/participations/status', async (req, res) => {
  const { id, status } = req.body;
  try {
    const update = await prisma.participation.update({
      where: { id: parseInt(id) },
      data: { status: status }
    });
    res.json(update);
  } catch (error) {
    res.status(500).json({ error: "Erreur lors de la mise à jour" });
  }
});

// Dans ton backend (ex: GET /participations/matches/:userId)
app.get('/participations/matches/:userId', async (req, res) => {
  const { userId } = req.params;
  const parsedUserId = parseInt(userId);

  try {
    const matches = await prisma.participation.findMany({
      where: {
        status: "ACCEPTE",
        OR: [
          { userId: parsedUserId },
          { session: { userId: parsedUserId } }
        ]
      },
      include: {
        user: { select: { id: true, nom: true, email: true, photoUrl: true } },
        session: {
          include: {
            user: { select: { id: true, nom: true, email: true, photoUrl: true } },
            // 1. Récupérer le dernier message (Texte + Date pour le "Time Ago")
            messages: {
              orderBy: { id: 'desc' },
              take: 1,
              select: {
                text: true,
                createdAt: true
              }
            },
            // 2. Compter dynamiquement les messages non lus (isRead: false)
            // On exclut les messages envoyés par l'utilisateur lui-même
            _count: {
              select: {
                messages: {
                  where: {
                    isRead: false,
                    userId: { not: parsedUserId }
                  }
                }
              }
            }
          }
        }
      }
    });
    res.json(matches);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erreur lors de la récupération des matchs" });
  }
});


app.get('/chat/history/:sessionId', async (req, res) => {
  const { sessionId } = req.params;
  const { userId } = req.query;
  try {
    const history = await prisma.message.findMany({
      where: {
        sessionId: parseInt(sessionId),  
          hiddenBy: {
          none: { userId: parseInt(userId) }
        }
      },

      orderBy: { createdAt: 'asc' },
      include: {
        user: { // 👈 On inclut les infos de l'auteur du message
          select: { photoUrl: true }
        }
      }// Du plus vieux au plus récent
    });
    const formattedHistory = history.map(m => ({
      ...m,
      photoUrl: m.user?.photoUrl // On remonte la photo au premier niveau
    }));

    res.json(formattedHistory);
  } catch (error) {
    res.status(500).json({ error: "Impossible de charger l'historique" });
  }
});


const uploadDir = './uploads';
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir);
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/'); // Vérifie bien le slash
  },
  filename: (req, file, cb) => {
    // On garde l'extension d'origine
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + '-' + file.originalname);
  }
});

const upload = multer({ storage: storage });

// La route doit utiliser upload.single('file')
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).send('Aucun fichier reçu par le serveur.');
  }
  const APP_IP = "192.168.137.1";
  const fileUrl = `http://${APP_IP}:5000/uploads/${req.file.filename}`;
  res.json({ url: fileUrl, name: req.file.originalname });
});

// ROUTE PROFIL (Utilise le même upload)
app.post('/api/user/update-avatar', upload.single('avatar'), async (req, res) => {
  try {
    const { userId } = req.body;

    const APP_IP = "192.168.137.1";
    const photoUrl = `http://${APP_IP}:5000/uploads/${req.file.filename}`;

    const updatedUser = await prisma.user.update({
      where: { id: parseInt(userId) },
      data: { photoUrl: photoUrl }
    });

    res.json({
      message: "Photo mise à jour !",
      photoUrl: updatedUser.photoUrl
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erreur lors de l'upload de l'avatar" });
  }
});

app.get('/users/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const user = await prisma.user.findUnique({
      where: { id: parseInt(id) },
      select: {
        id: true,
        nom: true,
        email: true,
        photoUrl: true // On récupère bien le champ que tu as ajouté
      }
    });

    if (!user) return res.status(404).json({ error: "Utilisateur non trouvé" });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.post('/api/chat/read-all', async (req, res) => {
  const { sessionId, userId } = req.body; // userId est celui qui LIT le message
  
  try {
    await prisma.message.updateMany({
      where: {
        sessionId: parseInt(sessionId),
        userId: { not: parseInt(userId) }, // On ne marque "lu" que les messages des AUTRES
        isRead: false
      },
      data: { isRead: true }
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Erreur mise à jour isRead" });
  }
});

// Route pour supprimer en base (Pour tout le monde)
app.post('/api/chat/delete-all', async (req, res) => {
  const { messageId } = req.body;
  await prisma.message.update({
    where: { id: messageId },
    data: { text: "Ce message a été supprimé", isDeleted: true }
  });
  res.json({ success: true });
});

app.post('/api/chat/hide-for-me', async (req, res) => {
  const { messageId, userId } = req.body;
  try {
    await prisma.hiddenMessage.create({
      data: {
        messageId: parseInt(messageId),
        userId: parseInt(userId)
      }
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: "Déjà ignoré" });
  }
});

const cron = require('node-cron');

// Planification : S'exécute chaque jour à MINUIT (00:00)
cron.schedule('0 0 * * *', async () => {
    console.log("🧹 Début de la maintenance StudySync...");
    
    // Définir la limite de 30 jours
    const dateLimite = new Date();
    dateLimite.setDate(dateLimite.getDate() - 30);

    try {
        // 1. Supprime définitivement les messages marqués "isDeleted" (pour tout le monde)
        const delAll = await prisma.message.deleteMany({
            where: {
                isDeleted: true,
                createdAt: { lt: dateLimite }
            }
        });

        // 2. Supprime les entrées de masquage "Pour moi" obsolètes
        // Si le message original est supprimé ou trop vieux
        const delHidden = await prisma.hiddenMessage.deleteMany({
            where: {
                message: { createdAt: { lt: dateLimite } }
            }
        });

        console.log(`✅ Nettoyage terminé : ${delAll.count} messages et ${delHidden.count} masquages supprimés.`);
    } catch (err) {
        console.error("❌ Erreur lors de la maintenance Cron:", err);
    }
});


server.listen(5000, '0.0.0.0', () => {
  console.log("Serveur accessible sur le réseau !");
});
