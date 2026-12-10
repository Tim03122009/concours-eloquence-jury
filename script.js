/**
 * Concours d'Éloquence - Jury Interface
 * 
 * RÔLES (séparation stricte) :
 * - Jury : saisie uniquement (notes fond/forme, votes repêchage, notes duels).
 * - Président : choix (repêchage) + bonus ; pas d’activation ni d’affichage global.
 * - Admin : activation (tours, bonus, classements) + affichage ; pas de saisie jury.
 * 
 * IMPORTANT - Mot de passe admin de secours:
 * En cas de perte du mot de passe administrateur principal,
 * vous pouvez toujours vous connecter avec:
 * - Identifiant: admin
 * - Mot de passe: admin-recovery-2024
 * 
 * Ce mot de passe de secours fonctionne toujours, même si
 * le mot de passe principal a été changé dans Firebase.
 */

import { db } from './firebase-init.js';
import { 
    collection, addDoc, query, where, getDocs, getDoc, getDocFromServer, doc, setDoc, updateDoc, deleteDoc, onSnapshot, increment, serverTimestamp 
} from "https://www.gstatic.com/firebasejs/10.1.0/firebase-firestore.js";
import {
    isJuryTutorialMode,
    initJuryTutorial,
    onIdentificationShown,
    onScoringInterfaceReady,
    onNewAccountConfirmShown,
    onNewAccountConfirmClosed,
    refreshTutorialPlacement
} from './jury-tutorial.js';

// --- VARIABLES GLOBALES (Ajout de localStorage) ---
let currentJuryName = localStorage.getItem('currentJuryName') || ''; // Stocke le juryId
let currentJuryDisplayName = localStorage.getItem('currentJuryDisplayName') || ''; // Stocke le nom affiché
let storedSessionId = localStorage.getItem('sessionId') || '';
let activeRoundId = null; // Will be loaded from database
let activeRoundName = ''; // Nom du tour actif
let activeRoundType = ''; // Type du tour actif (Notation individuelle, Repêchage, Duels, Classement)
let activeRoundTypeEpreuve = ''; // type_epreuve = duels | classement | notation | repêchage
let activeRoundNextCandidates = 'ALL'; // Nombre de candidats pour le tour suivant
let activeRoundClassementId = null; // Si type Classement : id du classement
let activeRoundClassementCode = null; // Si type Classement : code du classement
let selectedCandidateId = null;
let selectedScore1 = null; 
let selectedScore2 = null;
let selectedCandidate2Id = null;
let selectedScore1_c2 = null;
let selectedScore2_c2 = null;
// Petite finale — épreuve 2 (Œuvre contemporaine) : 4 notes (globale 30, fond 20, critère, note 20)
let selectedCandidateIdExo2 = null;
let selectedScore1Exo2 = null;  // globale /30
let selectedScore2Exo2 = null;  // fond /20
let selectedScore3Exo2 = null;   // critère spécifique
let selectedScore4Exo2 = null;   // note /20
let selectedCandidate2IdExo2 = null;
let selectedScore1_c2Exo2 = null;
let selectedScore2_c2Exo2 = null;
// Petite finale — épreuve 3 (Le temps des discours) : 4 notes (globale 30, fond 20, critère, note 20)
let selectedCandidateIdExo3 = null;
let selectedScore1Exo3 = null;  // globale /30
let selectedScore2Exo3 = null;  // fond /20
let selectedScore3Exo3 = null;  // critère spécifique
let selectedScore4Exo3 = null;  // note /20
// Petite finale — épreuve 4 (Artefact) : 1 note (fond /15), identique au mode "présentations" (1 candidat)
let selectedCandidateIdExo4 = null;
let selectedScore1Exo4 = null;  // fond /15
let CANDIDATES = [];

// Variables pour l'interface Repêchage
let repechageQualified = [];
let repechageEliminated = [];
let repechageScoresListener = null;
let roundChangeListener = null;
let sessionLockListener = null;

// Variables pour l'interface Duels (Fond + Forme pour chaque candidat)
let duelCandidate1 = null;
let duelScore1Fond = null;
let duelScore1Forme = null;
let duelCandidate2 = null;
let duelScore2Fond = null;
let duelScore2Forme = null;

// Variables pour l'interface Classement (lecture seule, sync temps réel)
let classementListener = null;
let isCurrentUserPresident = false;

/** Critère à évaluer pour la note « critère spécifique » en petite finale (assigné par l'admin). */
let currentJuryCriterePetiteFinale = '';

// Listeners temps réel (admin → jury : mise à jour sans recharger la page)
let roundsRealtimeListener = null;
let candidatesRealtimeListener = null;
let duelResultsRealtimeListener = null;
let juryAccountRealtimeListener = null;
let scoresRealtimeListener = null;
let juryLayoutPingListener = null;
let chronoSyncListener = null;
let juryMessagesListener = null;
let identificationMessagesListener = null;
const JURY_MSG_IDENTIFICATION_ID = 'screen_identification';
const juryMessageInfoTimers = new Map();
const juryMessageDismissedLocal = new Set();
const juryMessageLastSignalAt = new Map();
let lastSavedChronoMs = null; // dernier temps enregistré (config/chronoSync.saved)
let chronoTargetEnabled = false;
let chronoTargetMs = 0;
let chronoToleranceSec = 0;
let previousClassementEntriesForOvertake = null; // Entrées avant mise à jour (pour animation dépassement)

// Variables pour la configuration des tours
let ROUNDS = [];
let JURIES = [];

/** Positions pour "Mon classement" : 5 premières positions (1 à 5). */
const MON_CLASSEMENT_POSITIONS = ['1', '2', '3', '4', '5'];

/**
 * Charge les tours depuis Firebase
 */
async function loadRoundsConfig() {
    try {
        const snap = await getDoc(doc(db, "config", "rounds"));
        if (snap.exists()) {
            ROUNDS = snap.data().rounds || [];
        }
    } catch (e) {
        console.error('Erreur chargement rounds:', e);
    }
}

/**
 * Charge les jurys depuis Firebase
 */
async function loadJuriesConfig() {
    try {
        const accountsSnap = await getDocs(collection(db, "accounts"));
        JURIES = [];
        accountsSnap.forEach(docSnap => {
            const data = docSnap.data();
            JURIES.push({
                id: docSnap.id,
                name: data.name || docSnap.id,
                rounds: data.rounds || [],
                isPresident: data.isPresident || false
            });
        });
    } catch (e) {
        console.error('Erreur chargement jurys:', e);
    }
}

/**
 * Vérifie si tous les candidats actifs ont leurs notes complètes
 * et qualifie/élimine selon nextRoundCandidates
 * Cette fonction est appelée après chaque enregistrement de score
 */
async function checkAndQualifyCandidateFromJury(candidateId) {
    try {
        console.log(`🔍 [Jury] Vérification qualification pour candidat ${candidateId}...`);
        
        // Charger la configuration si nécessaire
        if (ROUNDS.length === 0) await loadRoundsConfig();
        if (JURIES.length === 0) await loadJuriesConfig();
        
        // Trouver le tour actif
        const activeRound = ROUNDS.find(r => r.id === activeRoundId);
        if (!activeRound) {
            console.log('❌ Tour actif non trouvé');
            return;
        }
        // Ne pas auto-qualifier les types ajoutés après le flux historique (9f721a41)
        const skipTypes = ['Petite finale', 'Grande finale', 'Classement'];
        const skipEpreuves = ['petite_finale', 'grande_finale', 'classement'];
        if (skipTypes.includes(activeRound.type) || skipEpreuves.includes(activeRound.type_epreuve)) {
            console.log('⏭️ Qualification auto ignorée pour ce type de tour');
            return;
        }
        const customNoteTypes = (Array.isArray(activeRound.noteTypes) && activeRound.noteTypes.length > 0)
            ? activeRound.noteTypes
            : null;
        
        // Charger les candidats frais depuis Firebase
        const candidatesDoc = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (!candidatesDoc.exists()) return;
        
        const allCandidates = candidatesDoc.data().candidates || [];
        const candidatesInRound = allCandidates.filter(c => c.tour === activeRoundId && c.status === 'Actif');
        
        if (candidatesInRound.length === 0) {
            console.log('❌ Aucun candidat actif dans ce tour');
            return;
        }
        
        // Jurys présents sur ce tour
        const juriesOnRound = JURIES.filter(j => j.rounds && j.rounds.includes(activeRoundId));
        if (juriesOnRound.length === 0) {
            console.log('❌ Aucun jury présent sur ce tour');
            return;
        }
        
        console.log(`📋 ${candidatesInRound.length} candidats actifs, ${juriesOnRound.length} jurys présents`);
        
        // Charger tous les scores du tour
        const scoresQuery = query(
            collection(db, "scores"),
            where("roundId", "==", activeRoundId)
        );
        const scoresSnap = await getDocs(scoresQuery);
        
        // Organiser les scores par candidat
        const scoresByCandidate = {};
        scoresSnap.forEach(docSnap => {
            const data = docSnap.data();
            if (!scoresByCandidate[data.candidateId]) {
                scoresByCandidate[data.candidateId] = {};
            }
            const juryId = data.juryId || data.juryName;
            scoresByCandidate[data.candidateId][juryId] = data;
        });
        
        // Vérifier si TOUS les candidats ont TOUTES leurs notes complètes
        let allCandidatesComplete = true;
        const candidateScores = [];
        
        for (const c of candidatesInRound) {
            const candidateScoreData = scoresByCandidate[c.id] || {};
            let isComplete = true;
            let totalScore = 0;
            
            for (const jury of juriesOnRound) {
                const scores = candidateScoreData[jury.id];
                if (customNoteTypes) {
                    const missing = customNoteTypes.some(nt => {
                        const v = scores ? scores[nt.field] : null;
                        return v == null || v === '' || v === '-';
                    });
                    if (missing) {
                        isComplete = false;
                        allCandidatesComplete = false;
                        break;
                    }
                    if (customNoteTypes.some(nt => scores[nt.field] === 'EL')) {
                        totalScore += 0;
                    } else {
                        customNoteTypes.forEach(nt => {
                            totalScore += (parseFloat(scores[nt.field]) || 0) * (Number(nt.coefficient) || 0);
                        });
                    }
                    continue;
                }
                if (!scores || 
                    !scores.score1 || scores.score1 === '-' ||
                    !scores.score2 || scores.score2 === '-') {
                    isComplete = false;
                    allCandidatesComplete = false;
                    break;
                }
                
                // Calculer le score (EL = 0)
                if (scores.score1 === 'EL' || scores.score2 === 'EL') {
                    totalScore += 0;
                } else {
                    const s1 = parseFloat(scores.score1) || 0;
                    const s2 = parseFloat(scores.score2) || 0;
                    totalScore += (s1 * 3 + s2);
                }
            }
            
            if (isComplete) {
                candidateScores.push({
                    id: c.id,
                    name: c.name,
                    totalScore: totalScore
                });
            }
        }
        
        // Si tous les candidats ne sont pas complets, on attend
        if (!allCandidatesComplete) {
            console.log(`⏳ En attente: ${candidatesInRound.length - candidateScores.length}/${candidatesInRound.length} candidat(s) sans notes complètes`);
            return;
        }
        
        console.log(`✅ Tous les ${candidatesInRound.length} candidats ont leurs notes complètes!`);
        
        const president = activeRound.eliminateIfPresidentAllEL
            ? (juriesOnRound.find(j => j.isPresident === true) || null)
            : null;
        const noteTypesForEl = customNoteTypes;
        const enriched = candidateScores.map(s => {
            let forceElim = false;
            if (president) {
                const ps = scoresByCandidate[s.id] && scoresByCandidate[s.id][president.id];
                if (ps) {
                    if (noteTypesForEl && noteTypesForEl.length) {
                        forceElim = noteTypesForEl.every(nt => ps[nt.field] === 'EL');
                    } else {
                        forceElim = ps.score1 === 'EL' && ps.score2 === 'EL';
                    }
                }
            }
            return { ...s, forceElimByPresidentEL: forceElim };
        });
        const forced = enriched.filter(s => s.forceElimByPresidentEL);
        const ranking = enriched.filter(s => !s.forceElimByPresidentEL).sort((a, b) => b.totalScore - a.totalScore);
        let qualifyCount;
        if (activeRound.nextRoundCandidates === 'ALL') {
            qualifyCount = ranking.length;
        } else {
            qualifyCount = parseInt(activeRound.nextRoundCandidates, 10);
            if (isNaN(qualifyCount)) qualifyCount = ranking.length;
            qualifyCount = Math.min(qualifyCount, ranking.length);
        }
        
        console.log(`🏆 Qualification: ${qualifyCount}/${ranking.length} candidats (+ ${forced.length} éliminé(s) président EL)`);
        
        let qualifiedCount = 0;
        let eliminatedCount = 0;
        forced.forEach(scoreData => {
            const c = allCandidates.find(cand => cand.id === scoreData.id);
            if (c) {
                c.status = 'Elimine';
                eliminatedCount++;
                console.log(`  ✗ ${c.name}: président tout EL → Éliminé`);
            }
        });
        ranking.forEach((scoreData, index) => {
            const c = allCandidates.find(cand => cand.id === scoreData.id);
            if (!c) return;
            if (index < qualifyCount) {
                c.status = 'Qualifie';
                qualifiedCount++;
                console.log(`  ✓ ${c.name}: ${scoreData.totalScore} pts → Qualifié (rang ${index + 1})`);
            } else {
                c.status = 'Elimine';
                eliminatedCount++;
                console.log(`  ✗ ${c.name}: ${scoreData.totalScore} pts → Éliminé (rang ${index + 1})`);
            }
        });
        
        // Sauvegarder les candidats
        await setDoc(doc(db, "candidats", "liste_actuelle"), { candidates: allCandidates });
        console.log(`✅ Qualification terminée: ${qualifiedCount} qualifié(s), ${eliminatedCount} éliminé(s)`);
        
    } catch (e) {
        console.error('❌ Erreur lors de la vérification qualification:', e);
    }
}

// --- INITIALISATION (Vérifie si le jury est déjà connecté ou si reset admin) ---
async function checkSessionAndStart() {
    try {
        const snap = await getDoc(doc(db, "config", "session"));
        const data = snap.exists() ? snap.data() : {};
        const firebaseSessionId = data.current_id || '1';
        const sessionLocked = data.sessionLocked === true;

        if (sessionLocked) {
            localStorage.removeItem('currentJuryName');
            localStorage.removeItem('currentJuryDisplayName');
            localStorage.removeItem('sessionId');
            showIdentificationOnly();
            setupIdentificationMessagesListener();
            setupJuryDiscussionListener();
            await displayActiveRoundOnLogin();
            const display = document.getElementById('active-round-display');
            if (display) display.textContent = 'Session verrouillée. Vous n\'avez plus accès aux modifications.';
            return;
        }

        if (storedSessionId !== firebaseSessionId && storedSessionId !== '') {
            logout(); // Reset forcé par l'admin
            return;
        }

        if (currentJuryName) {
            startScoring();
        } else {
            showIdentificationOnly();
            setupIdentificationMessagesListener();
            setupJuryDiscussionListener();
            await displayActiveRoundOnLogin(); // Afficher le tour en cours
        }
    } catch (e) {
        showIdentificationOnly();
        setupIdentificationMessagesListener();
        setupJuryDiscussionListener();
        await displayActiveRoundOnLogin(); // Afficher le tour en cours
    }
}

/** Affiche uniquement la page identification et masque la page jury (évite les deux en même temps). */
function showIdentificationOnly() {
    const scoringPage = document.getElementById('scoring-page');
    const identificationPage = document.getElementById('identification-page');
    if (scoringPage) {
        scoringPage.classList.remove('active');
        scoringPage.style.display = 'none';
    }
    if (identificationPage) {
        identificationPage.classList.add('active');
        identificationPage.style.display = '';
    }
    if (isJuryTutorialMode) {
        try { onIdentificationShown(); } catch (e) { console.error('tutoriel identification', e); }
    }
}

function logout() {
    const identificationPage = document.getElementById('identification-page');
    const scoringPage = document.getElementById('scoring-page');

    // Masquer la page jury immédiatement (classe + style pour forcer)
    if (scoringPage) {
        scoringPage.classList.remove('active');
        scoringPage.style.display = 'none';
        scoringPage.style.visibility = 'hidden';
    }
    // Afficher uniquement la page identification
    if (identificationPage) {
        identificationPage.classList.add('active');
        identificationPage.style.display = '';
        identificationPage.style.visibility = '';
    }

    // Nettoyer le listener de repêchage s'il existe
    if (repechageScoresListener) {
        repechageScoresListener();
        repechageScoresListener = null;
    }
    
    // Nettoyer le listener de changement de tour s'il existe
    if (roundChangeListener) {
        roundChangeListener();
        roundChangeListener = null;
    }
    if (sessionLockListener) {
        sessionLockListener();
        sessionLockListener = null;
    }
    if (classementListener) {
        classementListener();
        classementListener = null;
    }
    if (roundsRealtimeListener) {
        roundsRealtimeListener();
        roundsRealtimeListener = null;
    }
    if (candidatesRealtimeListener) {
        candidatesRealtimeListener();
        candidatesRealtimeListener = null;
    }
    if (duelResultsRealtimeListener) {
        duelResultsRealtimeListener();
        duelResultsRealtimeListener = null;
    }
    if (juryAccountRealtimeListener) {
        juryAccountRealtimeListener();
        juryAccountRealtimeListener = null;
    }
    if (scoresRealtimeListener) {
        scoresRealtimeListener();
        scoresRealtimeListener = null;
    }
    if (chronoSyncListener) {
        chronoSyncListener();
        chronoSyncListener = null;
    }
    if (juryMessagesListener) {
        juryMessagesListener();
        juryMessagesListener = null;
    }
    stopIdentificationMessagesListener();
    stopJuryDiscussionListener();
    juryMessageInfoTimers.forEach((t) => clearTimeout(t));
    juryMessageInfoTimers.clear();
    juryMessageLastSignalAt.clear();
    const msgRoot = document.getElementById('jury-admin-messages-root');
    if (msgRoot) msgRoot.innerHTML = '';
    lastSavedChronoMs = null;
    chronoTargetEnabled = false;
    chronoTargetMs = 0;
    chronoToleranceSec = 0;
    
    // Supprimer uniquement les données de session, garder les préférences de thème
    localStorage.removeItem('currentJuryName');
    localStorage.removeItem('currentJuryDisplayName');
    localStorage.removeItem('sessionId');
    // Note: on garde les clés theme_* pour préserver les préférences de chaque jury
    location.reload();
}

// Exposer la fonction logout globalement pour les onclick
window.logout = logout;

// Rafraîchir manuellement la liste des candidats
window.refreshCandidateList = async function() {
    console.log('🔄 Rafraîchissement de la liste des candidats...');
    await updateCandidateSelect(selectedCandidateId);
    
    // Fermer le menu burger après le rafraîchissement
    const menuContent = document.getElementById('menu-content-scoring');
    if (menuContent) {
        menuContent.classList.remove('active');
    }
};

/** Forcer la synchronisation avec les données admin (tours, candidats, duels) sans recharger la page. */
window.syncWithAdmin = async function() {
    try {
        const prevType = activeRoundType;
        const prevEpreuve = activeRoundTypeEpreuve;
        const prevRoundId = activeRoundId;
        const prevUiRev = juryUiRevisionOf((ROUNDS || []).find(r => r.id === activeRoundId));

        const snapRounds = await getDocFromServer(doc(db, "config", "rounds"));
        if (snapRounds.exists()) applyRoundsData(snapRounds.data());
        const snapCandidates = await getDocFromServer(doc(db, "candidats", "liste_actuelle"));
        if (snapCandidates.exists()) CANDIDATES = snapCandidates.data().candidates || [];

        const roundDisplay = document.getElementById('scoring-round-display');
        if (roundDisplay) roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';

        const nextUiRev = juryUiRevisionOf((ROUNDS || []).find(r => r.id === activeRoundId));
        if (prevType !== activeRoundType || prevEpreuve !== activeRoundTypeEpreuve || prevRoundId !== activeRoundId || prevUiRev !== nextUiRev) {
            showInterfaceForCurrentRound();
        } else {
            refreshCurrentJuryPanel();
        }

        const menuContent = document.getElementById('menu-content-scoring');
        if (menuContent) menuContent.classList.remove('active');
        if (typeof customAlert === 'function') await customAlert('✓ Données synchronisées avec l\'admin.');
        else alert('✓ Données synchronisées avec l\'admin.');
    } catch (e) {
        console.error('syncWithAdmin', e);
        if (typeof customAlert === 'function') await customAlert('Erreur de synchronisation : ' + e.message);
        else alert('Erreur : ' + e.message);
    }
};

// Changer le mot de passe du jury
window.changePassword = async function() {
    if (!currentJuryName) {
        alert('Vous devez être connecté pour changer votre mot de passe');
        return;
    }
    
    try {
        // Récupérer le compte actuel (currentJuryName contient maintenant le juryId)
        const accountDoc = await getDoc(doc(db, "accounts", currentJuryName));
        if (!accountDoc.exists()) {
            alert('Compte non trouvé');
            return;
        }
        
        const currentPassword = accountDoc.data().password || '';
        
        // Demander l'ancien mot de passe
        const oldPassword = await prompt('Ancien mot de passe (laisser vide si aucun):');
        if (oldPassword === null) return; // Annulé
        
        // Vérifier l'ancien mot de passe
        if (oldPassword !== currentPassword) {
            alert('Ancien mot de passe incorrect');
            return;
        }
        
        // Demander le nouveau mot de passe
        const newPassword = await prompt('Nouveau mot de passe (laisser vide pour aucun):');
        if (newPassword === null) return; // Annulé
        
        // Demander confirmation
        const confirmPassword = await prompt('Confirmer le nouveau mot de passe:');
        if (confirmPassword === null) return; // Annulé
        
        if (newPassword !== confirmPassword) {
            alert('Les mots de passe ne correspondent pas');
            return;
        }
        
        // Mettre à jour le mot de passe (currentJuryName = juryId)
        await setDoc(doc(db, "accounts", currentJuryName), {
            password: newPassword
        }, { merge: true });
        
        alert('✓ Mot de passe changé avec succès');
        
        // Fermer le menu burger
        const menuContent = document.getElementById('menu-content-scoring');
        if (menuContent) {
            menuContent.classList.remove('active');
        }
    } catch (e) {
        console.error('Erreur lors du changement de mot de passe:', e);
        alert('Erreur: ' + e.message);
    }
};

document.getElementById('logout-button').onclick = logout;

// --------------------------------------------------------------------------------
// GRILLES DE BOUTONS (Limitées à 5/10/15/20/Elim)
// --------------------------------------------------------------------------------
function applyScoreGridFill(gridEl, colCount) {
    if (!gridEl) return;
    const n = Math.max(1, colCount || 1);
    gridEl.classList.add('score-grid', 'score-grid-fill');
    gridEl.style.setProperty('--score-cols', String(n));
    gridEl.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
}

function createGrids() {
    const gridFond = document.getElementById('grid-fond');
    const gridForme = document.getElementById('grid-forme');
    if (!gridFond || !gridForme) return;
    const values = [5, 10, 15, 20];
    gridFond.innerHTML = ''; gridForme.innerHTML = '';
    values.forEach(val => {
        const btn1 = document.createElement('button');
        btn1.className = 'score-btn score-btn-1';
        btn1.textContent = val;
        btn1.onclick = () => selectScore(1, val, btn1);
        gridFond.appendChild(btn1);
        const btn2 = document.createElement('button');
        btn2.className = 'score-btn score-btn-2';
        btn2.textContent = val;
        btn2.onclick = () => selectScore(2, val, btn2);
        gridForme.appendChild(btn2);
    });
    const elim1 = document.createElement('button');
    elim1.className = 'score-btn score-btn-1 eliminated';
    elim1.textContent = 'Éliminé';
    elim1.onclick = () => selectScore(1, 'EL', elim1);
    gridFond.appendChild(elim1);
    applyScoreGridFill(gridFond, values.length + 1);
    applyScoreGridFill(gridForme, values.length);
}

function createGridsNotationTwo() {
    // Pour la Petite finale : curseur 0–20 comme les duels, sinon boutons 5/10/15/20/EL
    const isPetiteFinale = activeRoundType === 'Petite finale';
    const values = [5, 10, 15, 20];
    [1, 2].forEach(candNum => {
        const gridFond = document.getElementById('grid-fond-' + candNum);
        const gridForme = document.getElementById('grid-forme-' + candNum);
        if (!gridFond || !gridForme) return;
        gridFond.innerHTML = '';
        gridForme.innerHTML = '';

        if (isPetiteFinale) {
            gridFond.classList.remove('score-grid');
            gridForme.classList.remove('score-grid');
            gridFond.classList.add('duel-grid');
            gridForme.classList.add('duel-grid');
            // Petite finale : uniquement Fond (pas de note Forme)
            const pairs = [{ type: 1, key: 'fond', container: gridFond }];
            pairs.forEach(({ type, key, container }) => {
                const wrap = document.createElement('div');
                wrap.className = 'duel-score-input-wrap';
                const sliderId = `pf-slider-${key}-${candNum}`;
                const numId = `pf-num-${key}-${candNum}`;
                wrap.innerHTML = `
                    <div class="duel-slider-row">
                        <span class="duel-slider-endcap">0</span>
                        <input type="range" id="${sliderId}" min="0" max="20" value="0" class="duel-range-input">
                        <span class="duel-slider-endcap">20</span>
                        <input type="number" id="${numId}" min="0" max="20" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
                    </div>
                `;
                container.appendChild(wrap);
                const numEl = document.getElementById(numId);
                const sliderEl = document.getElementById(sliderId);
                const displayEl = document.getElementById(
                    key === 'fond'
                        ? (candNum === 1 ? 'display-score-1-fond' : 'display-score-2-fond')
                        : (candNum === 1 ? 'display-score-1-forme' : 'display-score-2-forme')
                );
                function setValue(v) {
                    const n = Math.min(20, Math.max(0, typeof v === 'number' ? v : parseInt(v, 10)));
                    if (isNaN(n)) return;
                    if (candNum === 1 && key === 'fond') selectedScore1 = String(n);
                    if (candNum === 1 && key === 'forme') selectedScore2 = String(n);
                    if (candNum === 2 && key === 'fond') selectedScore1_c2 = String(n);
                    if (candNum === 2 && key === 'forme') selectedScore2_c2 = String(n);
                    if (isPetiteFinale && key === 'fond') {
                        if (candNum === 1) selectedScore2 = '0';
                        else selectedScore2_c2 = '0';
                    }
                    if (numEl) numEl.value = n;
                    if (sliderEl) sliderEl.value = n;
                    if (displayEl) {
                        displayEl.textContent = (key === 'fond' ? 'Note Fond : ' : 'Note Forme : ') + n;
                    }
                    checkValidationNotationTwo();
                }
                if (numEl) {
                    numEl.addEventListener('input', () => setValue(numEl.value));
                    numEl.addEventListener('change', () => setValue(numEl.value));
                }
                if (sliderEl) {
                    sliderEl.addEventListener('input', () => setValue(sliderEl.value));
                }
            });
        } else {
            gridFond.classList.remove('duel-grid');
            gridForme.classList.remove('duel-grid');
            values.forEach(val => {
                const bf = document.createElement('button');
                bf.className = 'score-btn notation-cand' + candNum + ' notation-fond';
                bf.textContent = val;
                bf.onclick = () => selectScoreNotation(candNum, 1, val, bf);
                gridFond.appendChild(bf);
                const bm = document.createElement('button');
                bm.className = 'score-btn notation-cand' + candNum + ' notation-forme';
                bm.textContent = val;
                bm.onclick = () => selectScoreNotation(candNum, 2, val, bm);
                gridForme.appendChild(bm);
            });
            const elim = document.createElement('button');
            elim.className = 'score-btn notation-cand' + candNum + ' notation-fond eliminated';
            elim.textContent = 'Éliminé';
            elim.onclick = () => selectScoreNotation(candNum, 1, 'EL', elim);
            gridFond.appendChild(elim);
            applyScoreGridFill(gridFond, values.length + 1);
            applyScoreGridFill(gridForme, values.length);
        }
    });
    if (isPetiteFinale) {
        [1, 2].forEach(n => {
            const formEl = document.getElementById('grid-forme-' + n);
            if (formEl) formEl.closest('.control-group')?.style.setProperty('display', 'none');
        });
    }
}

/** Grilles Œuvre contemporaine (Petite finale — 1 candidat, 1 note sur 30) */
function createGridsNotationTwoExo2() {
    const isPetiteFinale = activeRoundType === 'Petite finale';
    if (!isPetiteFinale) return;
    const wrapper = document.getElementById('œuvre-notes-wrapper-2');
    if (!wrapper) return;
    wrapper.innerHTML = '';
    const top = document.createElement('div');
    top.className = 'œuvre-notes-top';
    top.innerHTML = `
        <label>Note globale du discours</label>
        <div class="duel-score-input-wrap">
            <div class="duel-slider-row">
                <span class="duel-slider-endcap">0</span>
                <input type="range" id="pf2-slider-globale-1" min="0" max="30" value="0" class="duel-range-input">
                <span class="duel-slider-endcap">30</span>
                <input type="number" id="pf2-num-globale-1" min="0" max="30" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
            </div>
        </div>
        <p id="display-oeuvre2-globale" class="selection-info">Note globale : -</p>
    `;
    wrapper.appendChild(top);
    const bindOeuvre2 = (sliderId, numId, displayId, maxVal, setScore) => {
        const s = document.getElementById(sliderId);
        const n = document.getElementById(numId);
        const d = document.getElementById(displayId);
        const setValue = (v) => {
            const num = Math.min(maxVal, Math.max(0, parseInt(String(v), 10)));
            if (isNaN(num)) return;
            setScore(String(num));
            if (n) n.value = num;
            if (s) s.value = num;
            if (d) d.textContent = num;
            checkValidationNotationTwoExo2();
        };
        if (n) { n.addEventListener('input', () => setValue(n.value)); n.addEventListener('change', () => setValue(n.value)); }
        if (s) s.addEventListener('input', () => setValue(s.value));
    };
    bindOeuvre2('pf2-slider-globale-1', 'pf2-num-globale-1', 'display-oeuvre2-globale', 30, v => { selectedScore1Exo2 = v; });
}

function selectScoreNotationExo2(candNum, type, value, element) {
    const suffix = candNum + 'b';
    if (candNum === 1) {
        if (type === 1) {
            selectedScore1Exo2 = value;
            document.querySelectorAll('#grid-fond-1b .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-1b-fond').textContent = value === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + value;
            if (value === 'EL') {
                selectedScore2Exo2 = 'EL';
                document.querySelectorAll('#grid-forme-1b .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = true; b.style.opacity = '0.4'; });
                document.getElementById('grid-forme-1b').style.opacity = '0.5';
                document.getElementById('grid-forme-1b').style.pointerEvents = 'none';
                document.getElementById('display-score-1b-forme').textContent = 'Note Forme : 0 (Éliminé)';
            } else {
                document.querySelectorAll('#grid-forme-1b .score-btn').forEach(b => { b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-1b').style.opacity = '1';
                document.getElementById('grid-forme-1b').style.pointerEvents = 'auto';
            }
        } else {
            selectedScore2Exo2 = value;
            document.querySelectorAll('#grid-forme-1b .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-1b-forme').textContent = 'Note Forme : ' + value;
        }
    } else {
        if (type === 1) {
            selectedScore1_c2Exo2 = value;
            document.querySelectorAll('#grid-fond-2b .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-2b-fond').textContent = value === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + value;
            if (value === 'EL') {
                selectedScore2_c2Exo2 = 'EL';
                document.querySelectorAll('#grid-forme-2b .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = true; b.style.opacity = '0.4'; });
                document.getElementById('grid-forme-2b').style.opacity = '0.5';
                document.getElementById('grid-forme-2b').style.pointerEvents = 'none';
                document.getElementById('display-score-2b-forme').textContent = 'Note Forme : 0 (Éliminé)';
            } else {
                document.querySelectorAll('#grid-forme-2b .score-btn').forEach(b => { b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-2b').style.opacity = '1';
                document.getElementById('grid-forme-2b').style.pointerEvents = 'auto';
            }
        } else {
            selectedScore2_c2Exo2 = value;
            document.querySelectorAll('#grid-forme-2b .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-2b-forme').textContent = 'Note Forme : ' + value;
        }
    }
    checkValidationNotationTwoExo2();
}

/** Crée les 4 contrôles Fond + Forme pour l'interface Duels : saisie manuelle (0-20) + slider 0 — 10 — 20. */
function createDuelGridsTwo() {
    const pairs = [
        { candNum: 1, type: 1, typeKey: 'fond' },
        { candNum: 1, type: 2, typeKey: 'forme' },
        { candNum: 2, type: 1, typeKey: 'fond' },
        { candNum: 2, type: 2, typeKey: 'forme' }
    ];
    pairs.forEach(({ candNum, type, typeKey }) => {
        const container = document.getElementById('duel-grid-' + typeKey + '-' + candNum);
        if (!container) return;
        container.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'duel-score-input-wrap';
        const numId = 'duel-num-' + candNum + '-' + typeKey;
        const sliderId = 'duel-slider-' + candNum + '-' + typeKey;
        wrap.innerHTML = `
            <div class="duel-slider-row">
                <span class="duel-slider-endcap">0</span>
                <input type="range" id="${sliderId}" min="0" max="20" value="0" class="duel-range-input">
                <span class="duel-slider-endcap">20</span>
                <input type="number" id="${numId}" min="0" max="20" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
            </div>
        `;
        container.appendChild(wrap);
        const numEl = document.getElementById(numId);
        const sliderEl = document.getElementById(sliderId);
        const displayEl = document.getElementById('duel-display-' + candNum + '-' + typeKey);
        function setDuelValue(v) {
            const n = Math.min(20, Math.max(0, typeof v === 'number' ? v : parseInt(v, 10)));
            if (isNaN(n)) return;
            if (candNum === 1 && type === 1) duelScore1Fond = n;
            if (candNum === 1 && type === 2) duelScore1Forme = n;
            if (candNum === 2 && type === 1) duelScore2Fond = n;
            if (candNum === 2 && type === 2) duelScore2Forme = n;
            numEl.value = n;
            sliderEl.value = n;
            if (displayEl) displayEl.textContent = (typeKey === 'fond' ? 'Note Fond : ' : 'Note Forme : ') + n;
            checkDuelValidation();
        }
        numEl.addEventListener('input', () => setDuelValue(numEl.value));
        numEl.addEventListener('change', () => setDuelValue(numEl.value));
        sliderEl.addEventListener('input', () => setDuelValue(sliderEl.value));
    });
}

function selectScoreNotation(candNum, type, value, element) {
    if (candNum === 1) {
        if (type === 1) {
            selectedScore1 = value;
            document.querySelectorAll('#grid-fond-1 .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-1-fond').textContent = value === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + value;
            if (value === 'EL') {
                selectedScore2 = 'EL';
                document.querySelectorAll('#grid-forme-1 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = true; b.style.opacity = '0.4'; });
                document.getElementById('grid-forme-1').style.opacity = '0.5';
                document.getElementById('grid-forme-1').style.pointerEvents = 'none';
                document.getElementById('display-score-1-forme').textContent = 'Note Forme : 0 (Éliminé)';
            } else {
                document.querySelectorAll('#grid-forme-1 .score-btn').forEach(b => { b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-1').style.opacity = '1';
                document.getElementById('grid-forme-1').style.pointerEvents = 'auto';
            }
        } else {
            selectedScore2 = value;
            document.querySelectorAll('#grid-forme-1 .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-1-forme').textContent = 'Note Forme : ' + value;
        }
    } else {
        if (type === 1) {
            selectedScore1_c2 = value;
            document.querySelectorAll('#grid-fond-2 .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-2-fond').textContent = value === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + value;
            if (value === 'EL') {
                selectedScore2_c2 = 'EL';
                document.querySelectorAll('#grid-forme-2 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = true; b.style.opacity = '0.4'; });
                document.getElementById('grid-forme-2').style.opacity = '0.5';
                document.getElementById('grid-forme-2').style.pointerEvents = 'none';
                document.getElementById('display-score-2-forme').textContent = 'Note Forme : 0 (Éliminé)';
            } else {
                document.querySelectorAll('#grid-forme-2 .score-btn').forEach(b => { b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-2').style.opacity = '1';
                document.getElementById('grid-forme-2').style.pointerEvents = 'auto';
            }
        } else {
            selectedScore2_c2 = value;
            document.querySelectorAll('#grid-forme-2 .score-btn').forEach(b => b.classList.remove('selected'));
            element.classList.add('selected');
            document.getElementById('display-score-2-forme').textContent = 'Note Forme : ' + value;
        }
    }
    checkValidationNotationTwo();
}

function selectScore(type, value, element) {
    if (type === 1) {
        selectedScore1 = value;
        document.querySelectorAll('.score-btn-1').forEach(b => b.classList.remove('selected'));
        element.classList.add('selected');
        
        // Si "EL" est sélectionné, griser la note 2 et la mettre automatiquement à "EL"
        if (value === 'EL') {
            selectedScore2 = 'EL'; 
            disableScore2Grid();
            document.getElementById('display-score-2').textContent = 'Note : 0 (Éliminé)';
        } else {
            // Réactiver la grille note 2 si elle était désactivée
            enableScore2Grid();
        }
    } else {
        selectedScore2 = value;
        document.querySelectorAll('.score-btn-2').forEach(b => b.classList.remove('selected'));
        element.classList.add('selected');
    }
    
    document.getElementById(`display-score-${type}`).textContent = `Note : ${value}`;
    checkValidation();
}

// Désactiver la grille de note 2 (quand EL est sélectionné pour note 1)
function disableScore2Grid() {
    const gridForme = document.getElementById('grid-forme');
    if (!gridForme) return;
    
    // Griser tous les boutons de la note 2
    document.querySelectorAll('.score-btn-2').forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.4';
        btn.style.cursor = 'not-allowed';
        btn.classList.remove('selected');
    });
    
    // Ajouter un style visuel pour indiquer que la section est désactivée
    gridForme.style.opacity = '0.5';
    gridForme.style.pointerEvents = 'none';
}

// Réactiver la grille de note 2
function enableScore2Grid() {
    const gridForme = document.getElementById('grid-forme');
    if (!gridForme) return;
    
    // Réactiver tous les boutons de la note 2
    document.querySelectorAll('.score-btn-2').forEach(btn => {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
    });
    
    // Retirer le style de désactivation
    gridForme.style.opacity = '1';
    gridForme.style.pointerEvents = 'auto';
    
    // Réinitialiser la note 2 si elle était à EL
    if (selectedScore2 === 'EL') {
        selectedScore2 = null;
        document.getElementById('display-score-2').textContent = 'Note Forme : -';
    }
}

function displayExistingScoresReadOnly(scores) {
    // Réinitialiser les sélections
    selectedScore1 = null;
    selectedScore2 = null;
    
    // Désactiver tous les boutons et les griser
    document.querySelectorAll('.score-btn').forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.5';
        btn.style.cursor = 'not-allowed';
        btn.classList.remove('selected');
    });
    
    // Afficher les notes existantes en les marquant comme sélectionnées
    const score1Value = scores.score1;
    const score2Value = scores.score2;
    
    // Sélectionner visuellement le bouton correspondant pour score1
    document.querySelectorAll('.score-btn-1').forEach(btn => {
        if (btn.textContent === String(score1Value) || (score1Value === 'EL' && btn.textContent === 'Éliminé')) {
            btn.classList.add('selected');
            btn.style.opacity = '0.7'; // Un peu plus visible pour le bouton sélectionné
        }
    });
    
    // Si score1 est "EL", griser complètement la grille de note 2
    const gridForme = document.getElementById('grid-forme');
    if (score1Value === 'EL') {
        if (gridForme) {
            gridForme.style.opacity = '0.3';
            gridForme.style.pointerEvents = 'none';
        }
        document.getElementById('display-score-1').textContent = `Note Fond : Éliminé`;
        document.getElementById('display-score-2').textContent = `Note Forme : 0 (Éliminé)`;
    } else {
        // Sélectionner visuellement le bouton correspondant pour score2
        document.querySelectorAll('.score-btn-2').forEach(btn => {
            if (btn.textContent === String(score2Value)) {
                btn.classList.add('selected');
                btn.style.opacity = '0.7'; // Un peu plus visible pour le bouton sélectionné
            }
        });
        
        // Mettre à jour l'affichage des notes
        document.getElementById('display-score-1').textContent = `Note Fond : ${score1Value}`;
        document.getElementById('display-score-2').textContent = `Note Forme : ${score2Value}`;
    }
}

function enableScoreButtons() {
    // Réactiver tous les boutons
    document.querySelectorAll('.score-btn').forEach(btn => {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        btn.classList.remove('selected');
    });
    
    // Réactiver la grille de note 2 (au cas où elle était désactivée par EL)
    const gridForme = document.getElementById('grid-forme');
    if (gridForme) {
        gridForme.style.opacity = '1';
        gridForme.style.pointerEvents = 'auto';
    }
    
    // Réinitialiser les affichages
    selectedScore1 = null;
    selectedScore2 = null;
    document.getElementById('display-score-1').textContent = 'Note Fond : -';
    document.getElementById('display-score-2').textContent = 'Note Forme : -';
}

// --------------------------------------------------------------------------------
// LOGIQUE DE NAVIGATION
// --------------------------------------------------------------------------------

document.getElementById('start-scoring-button').onclick = async () => {
    const name = document.getElementById('jury-name-input').value.trim();
    const password = document.getElementById('password-input').value; // Can be empty
    
    if (name.length < 2) {
        alert('Veuillez entrer un nom valide');
        return;
    }

    try {
        // Accès classement : identifiant "classement" et mot de passe vide (comme malus / qr / vidéo / finale)
        if (name.toLowerCase() === 'classement') {
            if (password && password.trim() !== '') {
                alert('Pour l\'accès au classement, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'classement.html';
            return;
        }

        // Accès interface malus : identifiant "malus" et mot de passe vide
        if (name.toLowerCase() === 'malus') {
            if (password && password.trim() !== '') {
                alert('Pour l\'interface malus, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'malus.html';
            return;
        }

        // Accès interface QR code : identifiant "qr code" et mot de passe vide
        if (name.toLowerCase() === 'qr code') {
            if (password && password.trim() !== '') {
                alert('Pour l\'interface QR code, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'qr.html';
            return;
        }

        // Accès interface vidéo : identifiant "vidéo" ou "video", mot de passe vide
        if (name.toLowerCase() === 'vidéo' || name.toLowerCase() === 'video') {
            if (password && password.trim() !== '') {
                alert('Pour l\'interface vidéo, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'video.html';
            return;
        }

        // Accès chronomètre candidats : identifiant "chronometre" / "chrono", mot de passe vide
        if (name.toLowerCase() === 'chronometre' || name.toLowerCase() === 'chronomètre' || name.toLowerCase() === 'chrono') {
            if (password && password.trim() !== '') {
                alert('Pour le chronomètre, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'chronometre.html';
            return;
        }

        // Accès interface grande finale : identifiant "final" ou "finale", mot de passe vide
        if (name.toLowerCase() === 'final' || name.toLowerCase() === 'finale') {
            if (password && password.trim() !== '') {
                alert('Pour l\'interface grande finale, laissez le mot de passe vide.');
                return;
            }
            window.location.href = 'finale.html';
            return;
        }

        // Vérification mode admin
        if (name.toLowerCase() === 'admin') {
            const adminDoc = await getDoc(doc(db, "config", "admin"));
            const storedPassword = adminDoc.exists() ? adminDoc.data().password : 'admin';
            
            // Mot de passe de secours hardcodé (en cas de perte du mot de passe principal)
            const BACKUP_ADMIN_PASSWORD = 'mot-de-passe-de-secours-2026!!';
            
            // Admin requires password
            if (!password) {
                alert('Veuillez entrer le mot de passe administrateur');
                return;
            }

            // Accepter soit le mot de passe stocké, soit le mot de passe de secours
            if (password === storedPassword || password === BACKUP_ADMIN_PASSWORD) {
                // Charger le thème personnel de l'admin depuis Firebase
                const adminTheme = adminDoc.exists() ? (adminDoc.data().theme || 'light') : 'light';
                localStorage.setItem('theme_admin', adminTheme);
                
                // Redirection vers admin.html
                window.location.href = 'admin.html';
            } else {
                alert('Mot de passe incorrect');
            }
            return;
        }

        // Chercher le compte par nom (nouvelle structure avec IDs numériques)
        const accountsSnap = await getDocs(collection(db, "accounts"));
        let accountDoc = null;
        let juryId = null;
        
        accountsSnap.forEach(doc => {
            const accountName = doc.data().name || doc.id;
            if (accountName === name) {
                accountDoc = doc;
                juryId = doc.id;
            }
        });
        
        if (accountDoc) {
            // Le compte existe - vérifier le mot de passe
            const storedPassword = accountDoc.data().password || '';
            
            if (password === storedPassword) {
                // Connexion réussie — vérifier que la session n'est pas verrouillée
                const sessionSnap = await getDoc(doc(db, "config", "session"));
                const sessionData = sessionSnap.exists() ? sessionSnap.data() : {};
                if (sessionData.sessionLocked === true) {
                    if (typeof customAlert === 'function') await customAlert('La session est verrouillée.\n\nVous n\'avez plus accès aux modifications.');
                    else alert('La session est verrouillée. Vous n\'avez plus accès aux modifications.');
                    return;
                }
                const firebaseSessionId = sessionData.current_id || '1';

                currentJuryName = juryId;  // Stocker l'ID du jury
                currentJuryDisplayName = accountDoc.data().name || name;  // Stocker le nom affiché
                storedSessionId = firebaseSessionId;
                localStorage.setItem('currentJuryName', juryId);
                localStorage.setItem('currentJuryDisplayName', currentJuryDisplayName);
                localStorage.setItem('sessionId', firebaseSessionId);
                
                // Charger le thème personnel du jury depuis Firebase
                const userTheme = accountDoc.data().theme || 'light';
                localStorage.setItem(`theme_${juryId}`, userTheme);
                
                // Appliquer le thème immédiatement
                if (typeof initTheme === 'function') {
                    initTheme();
                }
                
                startScoring();
            } else {
                alert('Mot de passe incorrect');
            }
        } else {
            // Le compte n'existe pas - vérifier le mot de passe par défaut
            // Charger le mot de passe par défaut depuis Firebase
            const juryDefaultsDoc = await getDoc(doc(db, "config", "juryDefaults"));
            const defaultPassword = juryDefaultsDoc.exists() ? (juryDefaultsDoc.data().defaultPassword || '') : '';
            
            // Vérifier que le mot de passe correspond au mot de passe par défaut
            if (password !== defaultPassword) {
                if (defaultPassword) {
                    alert(`❌ Mot de passe incorrect.\n\nPour créer un nouveau compte jury, vous devez utiliser le mot de passe par défaut fourni par l'administrateur.`);
                } else {
                    alert(`❌ Impossible de créer un compte.\n\nL'administrateur n'a pas encore configuré de mot de passe par défaut pour les jurys.\nContactez l'administrateur.`);
                }
                return;
            }
            
            // Proposer de créer le compte (customConfirm en tutoriel pour flécher « Confirmer »)
            let createAccountOk = false;
            if (isJuryTutorialMode && typeof customConfirm === 'function') {
                const confirmPromise = customConfirm(`Ce compte n'existe pas. Voulez-vous le créer ?`);
                try { onNewAccountConfirmShown(); } catch (e) { console.error('tutoriel confirm', e); }
                createAccountOk = await confirmPromise;
                try { onNewAccountConfirmClosed(); } catch (_) {}
                if (!createAccountOk && typeof window.__juryTutorialResumeLogin === 'function') {
                    window.__juryTutorialResumeLogin();
                }
            } else {
                createAccountOk = await confirm(`Ce compte n'existe pas. Voulez-vous le créer ?`);
            }
            if (createAccountOk) {
                // Générer un nouvel ID numérique
                let maxNum = 0;
                accountsSnap.forEach(doc => {
                    const match = doc.id.match(/^jury(\d+)$/);
                    if (match) {
                        const num = parseInt(match[1]);
                        if (num > maxNum) maxNum = num;
                    }
                });
                const newJuryId = `jury${maxNum + 1}`;
                
                // Déterminer si c'est le premier jury (président)
                const isFirstJury = accountsSnap.docs.length === 0;
                
                // Charger les tours pour déterminer les tours par défaut
                const roundsSnap = await getDoc(doc(db, "config", "rounds"));
                let defaultRounds = [];
                if (roundsSnap.exists()) {
                    const rounds = roundsSnap.data().rounds || [];
                    const activeRoundId = roundsSnap.data().activeRoundId || null;
                    const sortedRounds = [...rounds].sort((a, b) => a.order - b.order);
                    const activeRoundIndex = sortedRounds.findIndex(r => r.id === activeRoundId);
                    
                    defaultRounds = sortedRounds
                        .filter((r, index) => {
                            // Inclure le tour actif et tous les suivants
                            if (index < activeRoundIndex) return false;
                            
                            // Si c'est un repêchage, l'inclure seulement si c'est le président
                            if (r.type === 'Repêchage') {
                                return isFirstJury;
                            }
                            
                            return true;
                        })
                        .map(r => r.id);
                }
                
                // Créer le nouveau compte avec le mot de passe par défaut
                await setDoc(doc(db, "accounts", newJuryId), {
                    name: name,
                    password: defaultPassword,
                    theme: 'light',
                    createdAt: new Date(),
                    isPresident: isFirstJury,
                    rounds: defaultRounds
                });
                
                // Connexion automatique après création — vérifier que la session n'est pas verrouillée
                const sessionSnap = await getDoc(doc(db, "config", "session"));
                const sessionData = sessionSnap.exists() ? sessionSnap.data() : {};
                if (sessionData.sessionLocked === true) {
                    if (typeof customAlert === 'function') await customAlert('La session est verrouillée.\n\nVous n\'avez plus accès aux modifications.');
                    else alert('La session est verrouillée. Vous n\'avez plus accès aux modifications.');
                    return;
                }
                const firebaseSessionId = sessionData.current_id || '1';

                currentJuryName = newJuryId;  // Stocker l'ID du jury
                currentJuryDisplayName = name;  // Stocker le nom affiché
                storedSessionId = firebaseSessionId;
                localStorage.setItem('currentJuryName', newJuryId);
                localStorage.setItem('currentJuryDisplayName', name);
                localStorage.setItem('sessionId', firebaseSessionId);
                
                // Initialiser le thème pour le nouveau compte
                localStorage.setItem(`theme_${newJuryId}`, 'light');
                
                // Appliquer le thème immédiatement
                if (typeof initTheme === 'function') {
                    initTheme();
                }
                
                startScoring();
            }
        }
    } catch (e) {
        console.error('Erreur de connexion:', e);
        alert('Erreur de connexion: ' + e.message);
    }
};

async function displayActiveRoundOnLogin() {
    const snap = await getDoc(doc(db, "config", "rounds"));
    const display = document.getElementById('active-round-display');
    
    if (snap.exists()) {
        const rounds = snap.data().rounds || [];
        const activeId = snap.data().activeRoundId || null;
        const activeRound = rounds.find(r => r.id === activeId);
        
        if (activeRound) {
            display.textContent = `Tour en cours : ${activeRound.name}`;
        } else {
            display.textContent = 'Aucun tour actif';
        }
    } else {
        display.textContent = 'Tour en cours : 1er tour';
    }

    // Le texte du tour décale le champ identifiant : recaler le cadre tutoriel
    if (isJuryTutorialMode) {
        try { refreshTutorialPlacement(); } catch (e) { console.error('tutoriel refresh', e); }
    }
}

async function loadActiveRound() {
    const snap = await getDoc(doc(db, "config", "rounds"));
    if (snap.exists()) {
        const rounds = snap.data().rounds || [];
        activeRoundId = snap.data().activeRoundId || null;
        
        // Trouver le tour actif complet
        const activeRound = rounds.find(r => r.id === activeRoundId);
        if (activeRound) {
            activeRoundName = activeRound.name;
            activeRoundType = activeRound.type || 'Notation individuelle';
            activeRoundNextCandidates = activeRound.nextRoundCandidates || 'ALL';
            // type_epreuve = duels | classement | notation | repêchage | grande_finale (dérivé du type de tour)
            activeRoundTypeEpreuve = epreuveFromRound(activeRound);
            activeRoundClassementId = activeRound.classementId || null;
            activeRoundClassementCode = activeRound.codeClassement || activeRound.code || null;
        } else {
            activeRoundName = '';
            activeRoundType = 'Notation individuelle';
            activeRoundTypeEpreuve = 'notation';
            activeRoundNextCandidates = 'ALL';
            activeRoundClassementId = null;
            activeRoundClassementCode = null;
        }
        
        // Fallback: if no active round, use the first round or create default
        if (!activeRoundId) {
            if (rounds.length > 0) {
                const r0 = rounds[0];
                activeRoundId = r0.id;
                activeRoundName = r0.name;
                activeRoundType = r0.type || 'Notation individuelle';
                activeRoundTypeEpreuve = r0.type_epreuve || 'notation';
                activeRoundNextCandidates = r0.nextRoundCandidates || 'ALL';
                activeRoundClassementId = r0.classementId || null;
                activeRoundClassementCode = r0.codeClassement || r0.code || null;
            } else {
                activeRoundId = 'round1';
                activeRoundName = '1er tour';
                activeRoundType = 'Notation individuelle';
                activeRoundTypeEpreuve = 'notation';
                activeRoundNextCandidates = 'ALL';
                activeRoundClassementId = null;
                activeRoundClassementCode = null;
            }
        }
    } else {
        // Create default round configuration with 6 rounds (type_epreuve = duels pour Duels)
        activeRoundId = 'round1';
        activeRoundName = '1er tour';
        activeRoundTypeEpreuve = 'notation';
        activeRoundClassementId = null;
        activeRoundClassementCode = null;
        const defaultRounds = [
            {
                id: 'round1',
                order: 1,
                name: '1er tour',
                type: 'Notation individuelle',
                type_epreuve: 'notation',
                nextRoundCandidates: 'ALL',
                active: true
            },
            {
                id: 'round2',
                order: 2,
                name: 'Repechage 1er tour',
                type: 'Repêchage',
                type_epreuve: 'repechage',
                nextRoundCandidates: 18,
                active: false
            },
            {
                id: 'round3',
                order: 3,
                name: '2eme tour',
                type: 'Duels',
                type_epreuve: 'duels',
                nextRoundCandidates: 'ALL',
                active: false
            },
            {
                id: 'round4',
                order: 4,
                name: 'Repechage 2eme tour',
                type: 'Repêchage',
                type_epreuve: 'repechage',
                nextRoundCandidates: 7,
                active: false
            },
            {
                id: 'round5',
                order: 5,
                name: 'Demi-finale',
                type: 'Duels',
                type_epreuve: 'duels',
                nextRoundCandidates: 3,
                active: false
            },
            {
                id: 'round6',
                order: 6,
                name: 'Finale',
                type: 'Duels',
                type_epreuve: 'duels',
                nextRoundCandidates: 1,
                active: false
            }
        ];
        await setDoc(doc(db, "config", "rounds"), { 
            rounds: defaultRounds,
            activeRoundId: 'round1'
        });
    }
}

function epreuveFromRound(round) {
    if (!round) return 'notation';
    if (round.type === 'Duels') return 'duels';
    if (round.type === 'Classement') return 'classement';
    if (round.type === 'Repêchage') return 'repechage';
    if (round.type === 'Grande finale') return 'grande_finale';
    return round.type_epreuve || 'notation';
}

function getActiveRound() {
    return (ROUNDS || []).find(r => r.id === activeRoundId) || null;
}

function noteTypesToJuryCriteria(noteTypes) {
    return (noteTypes || []).map(nt => {
        let scale = nt.scale || 'step5';
        let allowZero = !!nt.allowZero;
        if (scale === 'step5from0') {
            scale = 'step5';
            allowZero = true;
        }
        return {
            id: nt.id,
            name: nt.name,
            field: nt.field,
            widget: (scale === 'step5' || scale === 'binary') ? 'buttons' : 'slider',
            scale,
            rangeMax: nt.rangeMax,
            allowZero: scale === 'step5' ? allowZero : false,
            allowEL: !!nt.allowEL,
            coefficient: nt.coefficient
        };
    });
}

function clampNotesLayout(layout) {
    const L = layout && typeof layout === 'object' ? layout : {};
    const w = Math.max(1, Math.min(6, parseInt(L.w, 10) || 2));
    const h = Math.max(1, Math.min(6, parseInt(L.h, 10) || 2));
    const col = Math.max(1, Math.min(7 - w, parseInt(L.col, 10) || 1));
    const row = Math.max(1, Math.min(7 - h, parseInt(L.row, 10) || 1));
    return { col, row, w, h };
}

function notesLayoutGridRows(criteria, compactUnused) {
    if (!compactUnused) return 6;
    let used = 0;
    (criteria || []).forEach(c => {
        const L = clampNotesLayout(c.layout);
        used = Math.max(used, L.row + L.h - 1);
    });
    if (used <= 2) return 2;
    if (used <= 4) return 4;
    return 6;
}

function ensureNotesLayouts(criteria) {
    let col = 1;
    let row = 1;
    (criteria || []).forEach(c => {
        if (c.layout && (c.layout.w || c.layout.h || c.layout.col || c.layout.row)) {
            c.layout = clampNotesLayout(c.layout);
            return;
        }
        if (col + 1 > 6) {
            col = 1;
            row += 2;
            if (row > 5) row = 1;
        }
        c.layout = { col, row, w: 2, h: 2 };
        col += 2;
    });
    return criteria;
}

function attachPreservedNoteLayouts(criteria, extrasByField) {
    return (criteria || []).map(c => {
        const prev = extrasByField && c.field ? extrasByField[c.field] : null;
        if (!prev) return c;
        if (prev.layout) c.layout = clampNotesLayout(prev.layout);
        if (prev.elLocksNext) c.elLocksNext = true;
        return c;
    });
}

function collectNoteLayoutsByField(ui) {
    const map = {};
    ((ui && ui.tabs) || []).forEach(tab => {
        (tab.criteria || []).forEach(c => {
            if (!c.field) return;
            map[c.field] = { layout: c.layout, elLocksNext: !!c.elLocksNext };
        });
    });
    return map;
}

function applyNoteTypesToJuryUi(ui, round) {
    if (!ui || !round || !Array.isArray(round.noteTypes) || !round.noteTypes.length) return ui;
    const layoutByField = collectNoteLayoutsByField(ui);
    const criteria = attachPreservedNoteLayouts(noteTypesToJuryCriteria(round.noteTypes), layoutByField);
    const tabs = ui.tabs || [];
    const notationTabs = tabs.filter(t => t.type === 'notation' || !t.type);
    if (notationTabs.length === 0) {
        tabs.unshift({ id: 'tab_notation', name: 'Notation', type: 'notation', intro: '', criteria });
        ui.tabs = tabs;
        ui.showTabsBar = true;
    } else if (notationTabs.length === 1) {
        notationTabs[0].criteria = criteria;
    } else {
        const used = new Set();
        notationTabs.forEach(tab => {
            tab.criteria = (tab.criteria || []).map(c => {
                const nt = round.noteTypes.find(t => t.id === c.id || t.field === c.field);
                if (!nt) return null;
                used.add(nt.field);
                return attachPreservedNoteLayouts(noteTypesToJuryCriteria([nt]), layoutByField)[0];
            }).filter(Boolean);
        });
        const extra = criteria.filter(c => !used.has(c.field));
        if (extra.length) {
            const last = notationTabs[notationTabs.length - 1];
            last.criteria = [...(last.criteria || []), ...extra];
        }
    }
    return ui;
}

function getActiveRoundJuryUi() {
    const round = getActiveRound();
    if (!round || round.type === 'Repêchage') return null;
    let ui = (round.juryUi && Array.isArray(round.juryUi.tabs) && round.juryUi.tabs.length)
        ? JSON.parse(JSON.stringify(round.juryUi))
        : null;
    if (ui && ui.forType && ui.forType !== (round.type || 'Notation individuelle')) ui = null;
    if (!ui && Array.isArray(round.noteTypes) && round.noteTypes.length) {
        const isIndiv = round.type === 'Notation individuelle' || round.type === 'Normal';
        const isSingle = isIndiv || round.type === 'Petite finale' || round.type === 'Grande finale';
        ui = {
            forType: round.type,
            showTabsBar: !isIndiv && round.type !== 'Grande finale',
            candidateCount: isSingle ? 1 : 2,
            validateLabel: 'Valider la notation',
            cardTitle1: 'Candidat',
            cardTitle2: 'Candidat 2',
            tabs: [{ id: 'tab_notation', name: 'Notation', type: 'notation', criteria: noteTypesToJuryCriteria(round.noteTypes) }]
        };
    }
    if (ui) applyNoteTypesToJuryUi(ui, round);
    return ui && ui.tabs && ui.tabs.length ? ui : null;
}

function juryUiRevisionOf(round) {
    const ui = round && round.juryUi;
    const ntSig = ((round && round.noteTypes) || []).map(t => `${t.field}:${t.name}:${t.scale}:${t.coefficient}:z${t.allowZero ? 1 : 0}:e${t.allowEL ? 1 : 0}`).join('|');
    if (!ui) return ntSig;
    const tabsSig = (ui.tabs || []).map(t => [t.id, t.type, t.personCount, t.personSource, t.name, (t.criteria || []).map(c => `${c.field}:${c.layout?.col},${c.layout?.row},${c.layout?.w}x${c.layout?.h}:${c.elLocksNext ? 'L' : ''}:z${c.allowZero ? 1 : 0}`).join('.')].join('~')).join('|');
    return String(ui.revision || '') + ':' + (ui.forType || '') + ':' + tabsSig + ':' + ntSig;
}

function formatChronoMs(ms) {
    const totalCs = Math.floor(Math.max(0, Number(ms) || 0) / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const sec = totalSec % 60;
    const min = Math.floor(totalSec / 60) % 100;
    const pad = (n, w) => String(n).padStart(w, '0');
    return pad(min, 2) + ':' + pad(sec, 2) + ',' + pad(cs, 2);
}

/** Badge coin haut-gauche du rectangle jury : dernier chrono enregistré. */
function ensureJuryChronoBadge() {
    const scoringPage = document.getElementById('scoring-page');
    if (!scoringPage) return null;
    let el = document.getElementById('jury-chrono-last');
    if (!el) {
        el = document.createElement('span');
        el.id = 'jury-chrono-last';
        el.className = 'jury-chrono-last';
        el.setAttribute('aria-live', 'polite');
        el.hidden = true;
    }
    if (el.parentElement !== scoringPage) {
        scoringPage.prepend(el);
    }
    return el;
}

function isJuryChronoInTargetZone(ms) {
    if (!chronoTargetEnabled) return null;
    if (Math.max(0, Number(ms) || 0) <= 0) return null; // 00:00,00 → couleur par défaut
    const tolMs = Math.max(0, Number(chronoToleranceSec) || 0) * 1000;
    const start = Math.max(0, chronoTargetMs - tolMs);
    const end = chronoTargetMs + tolMs;
    return ms >= start && ms <= end;
}

function updateJuryChronoBadge() {
    const el = ensureJuryChronoBadge();
    if (!el) return;
    if (lastSavedChronoMs == null) {
        el.hidden = true;
        el.textContent = '';
        el.classList.remove('time-in-zone', 'time-out-zone');
        return;
    }
    el.hidden = false;
    el.textContent = formatChronoMs(lastSavedChronoMs);
    el.classList.remove('time-in-zone', 'time-out-zone');
    const inZone = isJuryChronoInTargetZone(lastSavedChronoMs);
    if (inZone === true) el.classList.add('time-in-zone');
    else if (inZone === false) el.classList.add('time-out-zone');
}

function applyChronoSyncData(data) {
    const saved = Array.isArray(data && data.saved) ? data.saved : [];
    if (!saved.length) {
        lastSavedChronoMs = null;
    } else {
        let latest = saved[0];
        for (const item of saved) {
            if ((item.savedAt || 0) >= (latest.savedAt || 0)) latest = item;
        }
        lastSavedChronoMs = latest.ms != null ? Number(latest.ms) : null;
    }
    chronoTargetEnabled = !!(data && data.targetEnabled);
    chronoTargetMs = data && typeof data.targetMs === 'number' ? Math.max(0, data.targetMs) : 0;
    chronoToleranceSec = data && typeof data.toleranceSec === 'number' ? Math.max(0, data.toleranceSec) : 0;
    updateJuryChronoBadge();
}

function setupChronoSyncListener() {
    if (chronoSyncListener) return;
    chronoSyncListener = onSnapshot(doc(db, 'config', 'chronoSync'), (snap) => {
        try {
            applyChronoSyncData(snap.exists() ? snap.data() : {});
        } catch (e) {
            console.error('chronoSync listener', e);
        }
    }, (err) => {
        console.error('chronoSync listener', err);
    });
}

function showInterfaceForCurrentRound() {
    const customUi = getActiveRoundJuryUi();
    const useCustom = customUi && activeRoundType !== 'Repêchage' && activeRoundTypeEpreuve !== 'repechage';
    let done;
    if (useCustom) {
        done = showJuryUiInterface(customUi);
    } else if (activeRoundType === 'Repêchage' || activeRoundTypeEpreuve === 'repechage') {
        done = showRepechageInterface();
    } else if (activeRoundType === 'Duels' || activeRoundTypeEpreuve === 'duels') {
        done = showDuelsInterface();
    } else if (activeRoundType === 'Grande finale' || activeRoundTypeEpreuve === 'grande_finale') {
        done = showGrandeFinaleInterface();
    } else {
        done = showNotationInterface();
    }
    Promise.resolve(done).finally(() => {
        updateJuryChronoBadge();
        if (isJuryTutorialMode) {
            try { onScoringInterfaceReady(); } catch (e) { console.error('tutoriel scoring', e); }
        }
    });
}

/**
 * Applique les données rounds (config/rounds) en mémoire sans écrire en base.
 * Utilisé par le listener temps réel pour mettre à jour l'interface jury quand l'admin modifie les tours.
 */
function applyRoundsData(data) {
    if (!data) return;
    const rounds = data.rounds || [];
    ROUNDS = rounds;
    let newActiveId = data.activeRoundId || null;
    const activeRound = rounds.find(r => r.id === newActiveId);
    if (activeRound) {
        activeRoundId = newActiveId;
        activeRoundName = activeRound.name;
        activeRoundType = activeRound.type || 'Notation individuelle';
        activeRoundNextCandidates = activeRound.nextRoundCandidates || 'ALL';
        activeRoundTypeEpreuve = epreuveFromRound(activeRound);
        activeRoundClassementId = activeRound.classementId || null;
        activeRoundClassementCode = activeRound.codeClassement || activeRound.code || null;
    } else if (rounds.length > 0) {
        const r0 = rounds[0];
        ROUNDS = rounds;
        activeRoundId = r0.id;
        activeRoundName = r0.name;
        activeRoundType = r0.type || 'Notation individuelle';
        activeRoundTypeEpreuve = r0.type_epreuve || 'notation';
        activeRoundNextCandidates = r0.nextRoundCandidates || 'ALL';
        activeRoundClassementId = r0.classementId || null;
        activeRoundClassementCode = r0.codeClassement || r0.code || null;
    } else {
        activeRoundId = 'round1';
        activeRoundName = '1er tour';
        activeRoundType = 'Notation individuelle';
        activeRoundTypeEpreuve = 'notation';
        activeRoundNextCandidates = 'ALL';
        activeRoundClassementId = null;
        activeRoundClassementCode = null;
    }
}

/**
 * Rafraîchit le panneau jury visible (liste candidats, duels, repêchage, etc.) sans recharger la page.
 */
function refreshCurrentJuryPanel() {
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) {
        roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    }
    const tabNotation = document.getElementById('jury-tab-notation');
    const tabMonClassement = document.getElementById('jury-tab-mon-classement');
    const juryDuelsList = document.getElementById('jury-duels-list');
    const qualifiedList = document.getElementById('qualified-list');
    if (typeof fillJuryUiSelects === 'function' && document.querySelector('select[data-juryui-sel]')) {
        fillJuryUiSelects();
    }
    if (tabNotation && tabNotation.classList.contains('active')) {
        if (typeof updateNotationTwoSelects === 'function') updateNotationTwoSelects();
        if (typeof updateNotationTwoSelectsExo2 === 'function') updateNotationTwoSelectsExo2();
        if (typeof updateNotationSelectsExo3 === 'function') updateNotationSelectsExo3();
        if (document.getElementById('candidate-select') && typeof updateCandidateSelect === 'function') {
            updateCandidateSelect(selectedCandidateId);
        }
    }
    const activeTabBtn = document.querySelector('.jury-tab-btn.active');
    const activeTabIsDuels = !!(activeTabBtn && (
        activeTabBtn.getAttribute('data-tab-type') === 'duels' ||
        activeTabBtn.getAttribute('data-jury-tab') === 'duels'
    ));
    const duelsPanelActive = !!(juryDuelsList && juryDuelsList.closest('.jury-tab-content')?.classList.contains('active'));
    if ((activeTabIsDuels || duelsPanelActive) && typeof renderJuryDuelsPanel === 'function') {
        renderJuryDuelsPanel();
    }
    if (tabMonClassement && tabMonClassement.classList.contains('active')) {
        if (typeof renderJuryMonClassementPanel === 'function') renderJuryMonClassementPanel();
    }
    if (qualifiedList && typeof renderRepechageLists === 'function') {
        renderRepechageLists();
    }
    if (document.getElementById('grande-finale-validations-count') && typeof window.updateGrandeFinaleCounter === 'function') {
        window.updateGrandeFinaleCounter();
    }
}

async function startScoring() {
    await loadActiveRound(); // Load active round before starting
    
    // Vérifier que le jury a accès au tour actif et si c'est le président (bonus victoire)
    const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
    isCurrentUserPresident = juryDoc.exists() && juryDoc.data().isPresident === true;
    currentJuryCriterePetiteFinale = (juryDoc.exists() && juryDoc.data().criterePetiteFinale) ? String(juryDoc.data().criterePetiteFinale).trim() : '';
    if (juryDoc.exists()) {
        const juryData = juryDoc.data();
        const juryRounds = juryData.rounds || [];
        
        // Vérifier si le jury est autorisé à accéder au tour actif
        if (!juryRounds.includes(activeRoundId)) {
            let message = `❌ Accès refusé\n\nVous n'êtes pas autorisé à accéder au tour actuel "${activeRoundName}".\n\n`;
            
            // Si c'est un tour de repêchage, mentionner le président
            if (activeRoundType === 'Repêchage') {
                // Charger le président
                const accountsSnap = await getDocs(collection(db, "accounts"));
                let presidentName = null;
                accountsSnap.forEach(doc => {
                    const data = doc.data();
                    if (data.isPresident) {
                        presidentName = data.name || doc.id;
                    }
                });
                
                if (presidentName) {
                    message += `ℹ️ Les tours de repêchage sont gérés par le président (${presidentName}).\n\n`;
                } else {
                    message += `ℹ️ Les tours de repêchage sont gérés par le président du jury.\n\n`;
                }
            }
            
            message += `Veuillez vous reconnecter quand votre tour sera actif.\n\nContactez l'administrateur si vous pensez qu'il s'agit d'une erreur.`;
            
            await customAlert(message);
            logout();
            return;
        }
    }
    
    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) {
        roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    }
    const identificationPage = document.getElementById('identification-page');
    const scoringPage = document.getElementById('scoring-page');
    identificationPage.classList.remove('active');
    scoringPage.classList.add('active');
    // Réinitialiser les styles inline (évite que la page jury reste cachée après showIdentificationOnly)
    identificationPage.style.display = '';
    identificationPage.style.visibility = '';
    scoringPage.style.display = '';
    scoringPage.style.visibility = '';

    // Afficher l'interface appropriée selon le type de tour (le classement est en vue unique via identifiant "classement" sur la page d'accueil)
    showInterfaceForCurrentRound();
    
    // Écouter les changements de tour
    setupRoundChangeListener();
    // Écouter le verrouillage de session (expulsion immédiate si admin verrouille)
    setupSessionLockListener();
    // Mise à jour temps réel quand l'admin modifie tours, candidats, duels ou compte jury
    setupRealtimeListeners();
    // Dernier temps chronomètre enregistré (télécommande / chronometre.html)
    setupChronoSyncListener();
    // Messages envoyés par l'admin (plus ceux de l'écran d'identification)
    stopIdentificationMessagesListener();
    setupJuryMessagesListener();
    setupJuryDiscussionListener();
    updateJuryChronoBadge();
}

/**
 * Listeners temps réel : quand l'admin modifie config/rounds, candidats, duel_results ou accounts,
 * l'interface jury se met à jour sans recharger la page.
 */
function setupRealtimeListeners() {
    if (roundsRealtimeListener) return;
    const roundId = () => activeRoundId || 'round1';

    roundsRealtimeListener = onSnapshot(doc(db, "config", "rounds"), (snap) => {
        if (!snap.exists()) return;
        try {
            if (duelResultsRealtimeListener) {
                duelResultsRealtimeListener();
                duelResultsRealtimeListener = null;
            }
            if (scoresRealtimeListener) {
                scoresRealtimeListener();
                scoresRealtimeListener = null;
            }
            const data = snap.data();
            const prevType = activeRoundType;
            const prevEpreuve = activeRoundTypeEpreuve;
            const prevRoundId = activeRoundId;
            const prevUiRev = juryUiRevisionOf((ROUNDS || []).find(r => r.id === activeRoundId));
            applyRoundsData(data);
            const roundDisplay = document.getElementById('scoring-round-display');
            if (roundDisplay) roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
            const nextUiRev = juryUiRevisionOf((ROUNDS || []).find(r => r.id === activeRoundId));
            if (prevType !== activeRoundType || prevEpreuve !== activeRoundTypeEpreuve || prevRoundId !== activeRoundId || prevUiRev !== nextUiRev) {
                showInterfaceForCurrentRound();
            } else {
                refreshCurrentJuryPanel();
            }
            const qScores = query(
                collection(db, "scores"),
                where("juryId", "==", currentJuryName),
                where("roundId", "==", roundId())
            );
            scoresRealtimeListener = onSnapshot(qScores, () => {
                try { refreshCurrentJuryPanel(); } catch (e) { console.error('scoresRealtime', e); }
            });
            if (activeRoundTypeEpreuve === 'duels') {
                duelResultsRealtimeListener = onSnapshot(doc(db, "duel_results", roundId()), () => {
                    try { if (typeof renderJuryDuelsPanel === 'function') renderJuryDuelsPanel(); } catch (e) { console.error('duelResultsRealtime', e); }
                });
            }
        } catch (e) {
            console.error('roundsRealtime listener', e);
        }
    });

    if (!juryLayoutPingListener) {
        let skipPing = true;
        juryLayoutPingListener = onSnapshot(doc(db, "config", "juryLayoutPing"), (snap) => {
            if (skipPing) { skipPing = false; return; }
            if (!snap.exists()) return;
            const scoringPage = document.getElementById('scoring-page');
            if (!scoringPage || !scoringPage.classList.contains('active')) return;
            try { showInterfaceForCurrentRound(); } catch (e) { console.error('juryLayoutPing', e); }
        });
    }

    candidatesRealtimeListener = onSnapshot(doc(db, "candidats", "liste_actuelle"), (snap) => {
        if (!snap.exists()) return;
        try {
            CANDIDATES = snap.data().candidates || [];
            refreshCurrentJuryPanel();
        } catch (e) {
            console.error('candidatesRealtime listener', e);
        }
    });

    let accountFirst = true;
    juryAccountRealtimeListener = onSnapshot(doc(db, "accounts", currentJuryName), (snap) => {
        if (!snap.exists()) return;
        try {
            const data = snap.data();
            isCurrentUserPresident = data.isPresident === true;
            currentJuryCriterePetiteFinale = (data.criterePetiteFinale) ? String(data.criterePetiteFinale).trim() : '';
            if (!accountFirst) refreshCurrentJuryPanel();
            else accountFirst = false;
            const labelCritere = document.getElementById('label-critere-exo3');
            if (labelCritere) {
                labelCritere.textContent = currentJuryCriterePetiteFinale ? `Note critère spécifique (${currentJuryCriterePetiteFinale})` : 'Note critère spécifique';
            }
            const critereAssigneEl = document.getElementById('jury-critere-assigne');
            if (critereAssigneEl) {
                critereAssigneEl.textContent = currentJuryCriterePetiteFinale ? 'Critère à évaluer : ' + currentJuryCriterePetiteFinale : '';
                critereAssigneEl.style.display = currentJuryCriterePetiteFinale ? '' : 'none';
            }
        } catch (e) {
            console.error('juryAccountRealtime listener', e);
        }
    });

    if (activeRoundTypeEpreuve === 'duels') {
        let duelFirst = true;
        duelResultsRealtimeListener = onSnapshot(doc(db, "duel_results", roundId()), (snap) => {
            if (duelFirst) {
                duelFirst = false;
                return;
            }
            try {
                if (typeof renderJuryDuelsPanel === 'function') renderJuryDuelsPanel();
            } catch (e) {
                console.error('duelResultsRealtime listener', e);
            }
        });
    }

    const qScores = query(
        collection(db, "scores"),
        where("juryId", "==", currentJuryName),
        where("roundId", "==", roundId())
    );
    let scoresFirst = true;
    scoresRealtimeListener = onSnapshot(qScores, () => {
        if (scoresFirst) {
            scoresFirst = false;
            return;
        }
        try {
            refreshCurrentJuryPanel();
        } catch (e) {
            console.error('scoresRealtime listener', e);
        }
    });
}

/**
 * Écouter le verrouillage de session : si l'admin verrouille, expulser immédiatement le jury.
 */
function setupSessionLockListener() {
    if (sessionLockListener) return;
    let isFirstSnapshot = true;
    sessionLockListener = onSnapshot(doc(db, "config", "session"), (snap) => {
        if (isFirstSnapshot) {
            isFirstSnapshot = false;
            return;
        }
        if (!snap.exists()) return;
        const data = snap.data();
        if (data.sessionLocked === true) {
            if (typeof customAlert === 'function') {
                customAlert('La session a été verrouillée par l\'administrateur.\n\nVous n\'avez plus accès aux modifications.').then(() => { logout(); });
            } else {
                alert('La session a été verrouillée. Vous n\'avez plus accès.');
                logout();
            }
            return;
        }
        const firebaseSessionId = data.current_id || '1';
        if (storedSessionId !== firebaseSessionId) {
            if (typeof customAlert === 'function') {
                customAlert('Votre session a été invalidée.\n\nVous allez être déconnecté.').then(() => { logout(); });
            } else {
                logout();
            }
        }
    }, (err) => { console.error('sessionLockListener', err); });
}

/**
 * Écouter les changements de tour initiés par l'admin
 */
function setupRoundChangeListener() {
    // Si un listener existe déjà, ne pas en créer un nouveau
    if (roundChangeListener) {
        return;
    }
    
    console.log('🔄 Setting up round change listener...');
    
    let isFirstSnapshot = true;
    
    roundChangeListener = onSnapshot(doc(db, "config", "roundChange"), (docSnap) => {
        // Ignorer le premier snapshot (état initial)
        if (isFirstSnapshot) {
            isFirstSnapshot = false;
            console.log('⏭️ Skipping initial round change snapshot');
            return;
        }
        
        if (!docSnap.exists()) return;
        
        const data = docSnap.data();
        const newRoundId = data.newRoundId;
        const juriesOnNewRound = data.juriesOnNewRound || [];
        
        console.log(`🔔 Changement de tour détecté: ${newRoundId}`);
        console.log(`👥 Jurys présents sur le nouveau tour:`, juriesOnNewRound);
        
        // Vérifier si ce jury est présent sur le nouveau tour
        if (juriesOnNewRound.includes(currentJuryName)) {
            // Ce jury est présent sur le nouveau tour → recharger la page
            console.log('✅ Ce jury est présent sur le nouveau tour, rechargement...');
            location.reload();
        } else {
            // Ce jury n'est pas présent sur le nouveau tour → déconnecter
            console.log('❌ Ce jury n\'est pas présent sur le nouveau tour, déconnexion...');
            customAlert(`Le tour actif a changé.\n\nVous n'êtes pas autorisé à accéder au nouveau tour.\n\nVous allez être déconnecté.`).then(() => {
                logout();
            });
        }
    }, (error) => {
        console.error('❌ Error listening to round changes:', error);
    });
}

/**
 * Messages envoyés par l'admin (notifications silencieuses sur l'interface jury).
 */
function loadDismissedJuryMessages(recipientId) {
    const dismissedKey = `juryMsgDismissed_${recipientId}`;
    try {
        const stored = JSON.parse(localStorage.getItem(dismissedKey) || '[]');
        if (Array.isArray(stored)) stored.forEach(id => juryMessageDismissedLocal.add(`${recipientId}:${id}`));
    } catch (_) { /* ignore */ }
}

function isJuryMessageLocallyDismissed(recipientId, msgId) {
    return juryMessageDismissedLocal.has(`${recipientId}:${msgId}`);
}

function persistJuryMessageDismissed(msgId, recipientId) {
    const rid = recipientId || currentJuryName;
    if (!msgId || !rid) return;
    juryMessageDismissedLocal.add(`${rid}:${msgId}`);
    const key = `juryMsgDismissed_${rid}`;
    try {
        const prefix = `${rid}:`;
        const arr = Array.from(juryMessageDismissedLocal)
            .filter(k => k.startsWith(prefix))
            .map(k => k.slice(prefix.length))
            .slice(-80);
        localStorage.setItem(key, JSON.stringify(arr));
    } catch (_) { /* ignore */ }
}

function bindJuryMessagesSnapshot(recipientId, onUnsubStore) {
    const root = document.getElementById('jury-admin-messages-root');
    if (!root || !recipientId) return null;
    loadDismissedJuryMessages(recipientId);

    const qMsg = query(
        collection(db, 'jury_messages'),
        where('recipients', 'array-contains', recipientId)
    );

    return onSnapshot(qMsg, (snap) => {
        const visibleIds = new Set();
        snap.forEach((docSnap) => {
            const data = docSnap.data() || {};
            const id = docSnap.id;
            const responseType = data.responseType || 'info';
            const myResp = (data.responses && data.responses[recipientId]) || { status: 'pending' };

            if (isJuryMessageLocallyDismissed(recipientId, id)) return;
            if (responseType === 'info' && (myResp.status === 'seen' || myResp.seen === true)) return;
            if (responseType !== 'info' && myResp.status && myResp.status !== 'pending') return;

            visibleIds.add(id);
            upsertJuryAdminToast(id, data, recipientId);
        });

        root.querySelectorAll('.jury-admin-toast').forEach((el) => {
            if (el.getAttribute('data-recipient-id') !== recipientId) return;
            const mid = el.getAttribute('data-msg-id');
            if (mid && !visibleIds.has(mid)) {
                removeJuryAdminToast(mid, false);
            }
        });
    }, (err) => {
        console.error('juryMessagesListener', recipientId, err);
    });
}

function setupJuryMessagesListener() {
    if (juryMessagesListener || !currentJuryName) return;
    juryMessagesListener = bindJuryMessagesSnapshot(currentJuryName);
}

function setupIdentificationMessagesListener() {
    if (identificationMessagesListener || currentJuryName) return;
    identificationMessagesListener = bindJuryMessagesSnapshot(JURY_MSG_IDENTIFICATION_ID);
}

function stopIdentificationMessagesListener() {
    if (identificationMessagesListener) {
        identificationMessagesListener();
        identificationMessagesListener = null;
    }
    const root = document.getElementById('jury-admin-messages-root');
    if (!root) return;
    root.querySelectorAll(`.jury-admin-toast[data-recipient-id="${JURY_MSG_IDENTIFICATION_ID}"]`).forEach(el => {
        const mid = el.getAttribute('data-msg-id');
        if (mid) removeJuryAdminToast(mid, false);
        else el.remove();
    });
}

function escapeJuryToastHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function applyJuryMessageSignal(el, msgId, data, responseType) {
    const signalAt = Number(data.signalAt || 0);
    if (!signalAt) return;
    const prev = juryMessageLastSignalAt.get(msgId) || 0;
    if (signalAt <= prev) return;
    juryMessageLastSignalAt.set(msgId, signalAt);

    if (responseType === 'text') {
        el.classList.remove('is-collapsed');
        const collapseEl = el.querySelector('.jury-admin-toast-collapse');
        if (collapseEl) collapseEl.textContent = '▲';
    }

    el.classList.remove('is-signaling');
    // Force restart animation
    void el.offsetWidth;
    el.classList.add('is-signaling');
    const onEnd = () => {
        el.classList.remove('is-signaling');
        el.removeEventListener('animationend', onEnd);
    };
    el.addEventListener('animationend', onEnd);
}

function upsertJuryAdminToast(msgId, data, recipientId) {
    const root = document.getElementById('jury-admin-messages-root');
    if (!root) return;
    const rid = recipientId || currentJuryName || JURY_MSG_IDENTIFICATION_ID;

    let el = null;
    root.querySelectorAll('.jury-admin-toast').forEach((node) => {
        if (node.getAttribute('data-msg-id') === msgId) el = node;
    });
    const responseType = data.responseType || 'info';
    const message = data.message || '';
    const isNew = !el;

    if (!el) {
        el = document.createElement('div');
        el.className = 'jury-admin-toast';
        el.setAttribute('data-msg-id', msgId);
        el.setAttribute('data-response-type', responseType);
        el.setAttribute('data-recipient-id', rid);
        root.prepend(el);
    }

    // Ne pas reconstruire si le jury est en train de taper une réponse
    if (!isNew && responseType === 'text' && el.querySelector('textarea') === document.activeElement) {
        applyJuryMessageSignal(el, msgId, data, responseType);
        return;
    }
    if (!isNew && el.dataset.builtMessage === message && el.dataset.builtType === responseType) {
        applyJuryMessageSignal(el, msgId, data, responseType);
        return;
    }

    const collapsed = el.classList.contains('is-collapsed');
    let actionsHtml = '';
    if (responseType === 'yesno') {
        actionsHtml = `<div class="jury-admin-toast-actions">
            <button type="button" class="jury-admin-toast-square yes" title="Oui" aria-label="Oui" data-answer="yes">✓</button>
            <button type="button" class="jury-admin-toast-square no" title="Non" aria-label="Non" data-answer="no">✕</button>
        </div>`;
    } else if (responseType === 'text') {
        actionsHtml = `<div class="jury-admin-toast-reply">
            <textarea placeholder="Votre réponse…" rows="3"></textarea>
            <button type="button" class="jury-admin-toast-send">Envoyer la réponse</button>
        </div>`;
    }

    const progressHtml = responseType === 'info'
        ? `<div class="jury-admin-toast-progress" aria-hidden="true"><div class="jury-admin-toast-progress-bar"></div></div>`
        : '';

    const collapseBtn = responseType === 'text'
        ? `<button type="button" class="jury-admin-toast-collapse" title="Réduire / agrandir" aria-label="Réduire ou agrandir">${collapsed ? '▼' : '▲'}</button>`
        : '';

    el.innerHTML = `
        ${progressHtml}
        <div class="jury-admin-toast-header">
            <span>Equipe d'organisation</span>
            ${collapseBtn}
        </div>
        <div class="jury-admin-toast-body">${escapeJuryToastHtml(message)}</div>
        ${actionsHtml}
    `;
    el.dataset.builtMessage = message;
    el.dataset.builtType = responseType;
    el.setAttribute('data-recipient-id', rid);
    if (collapsed) el.classList.add('is-collapsed');

    const collapseEl = el.querySelector('.jury-admin-toast-collapse');
    if (collapseEl) {
        collapseEl.onclick = () => {
            const nowCollapsed = el.classList.toggle('is-collapsed');
            collapseEl.textContent = nowCollapsed ? '▼' : '▲';
        };
    }

    el.querySelectorAll('.jury-admin-toast-square').forEach((btn) => {
        btn.onclick = () => answerJuryAdminMessage(msgId, btn.getAttribute('data-answer'), rid);
    });

    const sendBtn = el.querySelector('.jury-admin-toast-send');
    if (sendBtn) {
        sendBtn.onclick = () => {
            const ta = el.querySelector('textarea');
            const text = (ta && ta.value || '').trim();
            if (!text) return;
            answerJuryAdminMessage(msgId, text, rid);
        };
    }

    if (responseType === 'info' && isNew && !juryMessageInfoTimers.has(msgId)) {
        const timer = setTimeout(() => {
            juryMessageInfoTimers.delete(msgId);
            markJuryAdminMessageSeen(msgId, rid);
            removeJuryAdminToast(msgId, true);
        }, 15000);
        juryMessageInfoTimers.set(msgId, timer);
    }

    applyJuryMessageSignal(el, msgId, data, responseType);
}

function removeJuryAdminToast(msgId, animate) {
    const root = document.getElementById('jury-admin-messages-root');
    if (!root) return;
    let el = null;
    root.querySelectorAll('.jury-admin-toast').forEach((node) => {
        if (node.getAttribute('data-msg-id') === msgId) el = node;
    });
    if (!el) return;
    const clearTimer = juryMessageInfoTimers.get(msgId);
    if (clearTimer) {
        clearTimeout(clearTimer);
        juryMessageInfoTimers.delete(msgId);
    }
    if (!animate) {
        el.remove();
        return;
    }
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 280);
}

async function markJuryAdminMessageSeen(msgId, recipientId) {
    const rid = recipientId || currentJuryName;
    persistJuryMessageDismissed(msgId, rid);
    if (!rid || !msgId) return;
    try {
        await updateDoc(doc(db, 'jury_messages', msgId), {
            [`responses.${rid}`]: {
                status: 'seen',
                seen: true,
                answeredAtMs: Date.now()
            }
        });
    } catch (e) {
        console.error('markJuryAdminMessageSeen', e);
    }
}

async function answerJuryAdminMessage(msgId, answer, recipientId) {
    const rid = recipientId || currentJuryName;
    if (!rid || !msgId) return;
    const root = document.getElementById('jury-admin-messages-root');
    const toastEl = root && Array.from(root.querySelectorAll('.jury-admin-toast')).find(n => n.getAttribute('data-msg-id') === msgId);
    if (toastEl) {
        toastEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
        const ta = toastEl.querySelector('textarea');
        if (ta) ta.disabled = true;
    }
    try {
        await updateDoc(doc(db, 'jury_messages', msgId), {
            [`responses.${rid}`]: {
                status: 'answered',
                answer,
                answeredAtMs: Date.now()
            }
        });
        persistJuryMessageDismissed(msgId, rid);
        removeJuryAdminToast(msgId, true);
    } catch (e) {
        console.error('answerJuryAdminMessage', e);
        if (toastEl) {
            toastEl.querySelectorAll('button').forEach(b => { b.disabled = false; });
            const ta = toastEl.querySelector('textarea');
            if (ta) ta.disabled = false;
        }
        if (typeof customAlert === 'function') {
            await customAlert('Impossible d\'envoyer la réponse : ' + (e.message || e));
        }
    }
}

async function updateCandidateSelect(preserveSelection = null) {
    const docSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
    if (docSnap.exists()) CANDIDATES = docSnap.data().candidates || [];

    const q = query(
        collection(db, "scores"), 
        where("juryId", "==", currentJuryName),  // currentJuryName contient maintenant le juryId
        where("roundId", "==", activeRoundId || 'round1')
    );
    const snap = await getDocs(q);
    
    // Créer un map des candidats avec leurs scores complets
    const scoresByCandidate = {};
    snap.docs.forEach(d => {
        const data = d.data();
        scoresByCandidate[data.candidateId] = data;
    });

    const select = document.getElementById('candidate-select');
    const currentSelection = preserveSelection || selectedCandidateId;
    select.innerHTML = '<option value="" disabled selected>-- Choisir un candidat --</option>';

    // Filtrer les candidats : seulement ceux du tour actif
    const filteredCandidates = CANDIDATES.filter(c => c.tour === activeRoundId);
    
    // Trier par ID (ordre de passage)
    const sortedCandidates = filteredCandidates.sort((a, b) => {
        // Comparer les IDs numériques
        const idA = parseInt(a.id) || 0;
        const idB = parseInt(b.id) || 0;
        return idA - idB;
    });

    sortedCandidates.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.id;
        
        // Vérifier le statut du candidat
        const isQualifiedOrEliminated = (c.status === 'Qualifie' || c.status === 'Elimine');
        const isActive = (c.status === 'Actif' || c.status === 'Reset');
        
        // Vérifier si les deux notations sont complètes
        const scores = scoresByCandidate[c.id];
        const bothScoresSet = scores && 
                              scores.score1 && scores.score1 !== '-' && 
                              scores.score2 && scores.score2 !== '-';
        
        if (isQualifiedOrEliminated) {
            // Candidats qualifiés ou éliminés : affichés en grisé
            opt.textContent = `${c.id} - ${c.name} (${c.status})`;
            opt.disabled = true;
            opt.style.color = '#999';
            opt.style.fontStyle = 'italic';
        } else if (isActive) {
            // Candidats actifs : disponibles pour notation
            if (bothScoresSet) {
                opt.textContent = `${c.id} - ${c.name} ✓`;
            } else {
                opt.textContent = `${c.id} - ${c.name}`;
            }
        } else {
            // Autres statuts (Reset, etc.)
        opt.textContent = `${c.id} - ${c.name}`;
        }
        
        // Restaurer la sélection si demandé
        if (currentSelection && c.id === currentSelection) {
            opt.selected = true;
        }
        
        select.appendChild(opt);
    });
}

// Rafraîchir la liste quand on clique sur le dropdown (pour voir les dernières mises à jour)
document.getElementById('candidate-select').onfocus = async () => {
    console.log('🔄 Rafraîchissement de la liste (clic sur dropdown)...');
    await updateCandidateSelect(selectedCandidateId);
};

document.getElementById('candidate-select').onchange = async (e) => {
    selectedCandidateId = e.target.value;
    const c = CANDIDATES.find(x => x.id === selectedCandidateId);
    
    // Sanity check: Re-vérifier le statut du candidat en temps réel
    const q = query(
        collection(db, "scores"), 
        where("candidateId", "==", selectedCandidateId),
        where("juryName", "==", currentJuryName)
    );
    const snap = await getDocs(q);
    
    // Charger les verrous
    const lockSnap = await getDoc(doc(db, "config", "locks"));
    const locks = lockSnap.exists() ? lockSnap.data().locks || {} : {};
    const isLocked = locks[selectedCandidateId]?.[currentJuryName] || false;
    
    // Vérifier si les deux notations sont complètes
    const scores = snap.docs.length > 0 ? snap.docs[0].data() : null;
    const bothScoresSet = scores && 
                          scores.score1 && scores.score1 !== '-' && 
                          scores.score2 && scores.score2 !== '-';
    
    if (isLocked) {
        alert(`⚠️ Ce candidat est verrouillé pour votre jury.\nVous ne pouvez pas le noter.`);
        selectedCandidateId = null;
        document.getElementById('candidate-select').value = '';
        document.getElementById('selected-candidate-display').textContent = '';
        checkValidation();
        // Rafraîchir la liste des candidats pour refléter les changements
        await updateCandidateSelect();
        return;
    }
    
    if (bothScoresSet) {
        const confirmOverwrite = confirm(
            `⚠️ Attention !\n\nVous avez déjà noté ce candidat:\n` +
            `- Argumentation: ${scores.score1}\n` +
            `- Réponse aux questions: ${scores.score2}\n\n` +
            `Voulez-vous modifier ces notes ?`
        );
        if (!confirmOverwrite) {
            selectedCandidateId = null;
            document.getElementById('candidate-select').value = '';
            document.getElementById('selected-candidate-display').textContent = '';
            checkValidation();
            // Rafraîchir la liste des candidats pour refléter les changements
            await updateCandidateSelect();
            return;
        }
    }
    
    document.getElementById('selected-candidate-display').textContent = `Candidat : ${c.name}`;
    checkValidation();
    
    // Rafraîchir la liste après sélection pour montrer l'état à jour des autres candidats
    // (en préservant la sélection actuelle)
    await updateCandidateSelect(selectedCandidateId);
};

function checkValidation() {
    document.getElementById('validate-button').disabled = !(selectedCandidateId && selectedScore1 && selectedScore2);
}

// --------------------------------------------------------------------------------
// GESTION MODALE ET ENVOI
// --------------------------------------------------------------------------------
document.getElementById('validate-button').onclick = async () => {
    // Sanity check: Re-vérifier le statut avant d'ouvrir la modale
    const lockSnap = await getDoc(doc(db, "config", "locks"));
    const locks = lockSnap.exists() ? lockSnap.data().locks || {} : {};
    const isLocked = locks[selectedCandidateId]?.[currentJuryName] || false;
    
    if (isLocked) {
        alert(`❌ Ce candidat est maintenant verrouillé.\nVous ne pouvez plus modifier cette notation.`);
        location.reload();
        return;
    }
    
    const c = CANDIDATES.find(x => x.id === selectedCandidateId);
    document.getElementById('modal-candidate').textContent = c.name;
    document.getElementById('modal-s1').textContent = selectedScore1;
    document.getElementById('modal-s2').textContent = selectedScore2;
    document.getElementById('confirmation-modal').style.display = 'flex';
};

document.getElementById('cancel-send-button').onclick = () => {
    document.getElementById('confirmation-modal').style.display = 'none';
};

document.getElementById('confirm-send-button').onclick = async () => {
    document.getElementById('confirmation-modal').style.display = 'none';
    
    try {
        // Sanity check: Re-vérifier si le candidat est verrouillé ou déjà noté
        const lockSnap = await getDoc(doc(db, "config", "locks"));
        const locks = lockSnap.exists() ? lockSnap.data().locks || {} : {};
        const isLocked = locks[selectedCandidateId]?.[currentJuryName] || false;
        
        if (isLocked) {
            alert(`❌ Ce candidat est maintenant verrouillé.\nImpossible d'enregistrer la notation.`);
            location.reload();
            return;
        }
        
        // Récupérer le nom du jury depuis le document accounts
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? (juryDoc.data().name || currentJuryName) : currentJuryName;
        
        // Vérifier si un score existe déjà pour ce candidat, ce jury et ce tour
        const q = query(
            collection(db, "scores"), 
            where("candidateId", "==", selectedCandidateId),
            where("juryId", "==", currentJuryName),  // Chercher par juryId
            where("roundId", "==", activeRoundId || 'round1')
        );
        const existingScores = await getDocs(q);
        
        const scoreData = {
            juryId: currentJuryName,  // ID du jury (jury1, jury2, etc.)
            juryName: juryName,       // Nom affiché du jury (dénormalisé pour performance)
            candidateId: selectedCandidateId,
            roundId: activeRoundId || 'round1',
            score1: selectedScore1,
            score2: selectedScore2,
            timestamp: new Date()
        };
        
        if (!existingScores.empty) {
            // Sanity check: Nettoyer les doublons s'ils existent
            if (existingScores.docs.length > 1) {
                console.warn(`⚠️ ${existingScores.docs.length} doublons détectés, nettoyage...`);
                // Supprimer tous les doublons
                for (let i = 1; i < existingScores.docs.length; i++) {
                    await deleteDoc(doc(db, "scores", existingScores.docs[i].id));
                }
            }
            
            // Mettre à jour le score existant (évite les doublons)
            const existingDoc = existingScores.docs[0];
            console.log(`✏️ Mise à jour du score existant pour ${selectedCandidateId}`);
            await setDoc(doc(db, "scores", existingDoc.id), scoreData);
        } else {
            // Créer un nouveau score
            console.log(`✨ Création d'un nouveau score pour ${selectedCandidateId}`);
            await addDoc(collection(db, "scores"), scoreData);
        }
        
        // Réinitialiser le formulaire et rafraîchir la liste sans recharger la page
        selectedCandidateId = null;
        selectedScore1 = null;
        selectedScore2 = null;
        document.getElementById('selected-candidate-display').textContent = '';
        document.querySelectorAll('.score-btn').forEach(btn => btn.classList.remove('selected'));
        document.querySelectorAll('.elim-btn').forEach(btn => btn.classList.remove('eliminated'));
        checkValidation();
        
        // Rafraîchir la liste des candidats pour montrer l'état à jour
        await updateCandidateSelect();
        
        // Vérifier si tous les candidats ont leurs notes et qualifier/éliminer
        const savedCandidateId = scoreData.candidateId;
        setTimeout(async () => {
            await checkAndQualifyCandidateFromJury(savedCandidateId);
        }, 500);
        
        alert("✓ Notation enregistrée avec succès !");
    } catch (e) { 
        alert("Erreur d'envoi : " + e.message); 
    }
};

// ========================================
// INTERFACES SPÉCIFIQUES PAR TYPE DE TOUR
// ========================================

/**
 * Interface Grande finale : un seul onglet avec 3 boutons (candidats), Valider, et compteur de validations.
 * Chaque validation = +1 point pour le candidat choisi (score1 = nombre de votes, score2 = 0).
 */
async function showGrandeFinaleInterface() {
    const scoringPage = document.getElementById('scoring-page');
    const roundId = activeRoundId || 'round1';

    let candidates = CANDIDATES.filter(c => c.tour === roundId);
    if (candidates.length === 0) {
        const candSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (candSnap.exists()) {
            CANDIDATES = candSnap.data().candidates || [];
            candidates = CANDIDATES.filter(c => c.tour === roundId);
        }
    }
    const finaleCandidates = candidates.slice(0, 3).sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));

    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()">
                <span></span><span></span><span></span>
            </div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()">
                        <div class="toggle-slider"></div>
                    </div>
                </div>
                <div class="menu-item" onclick="refreshCandidateList()">🔄 Rafraîchir la liste</div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        <h2 style="text-align: center; margin-bottom: var(--spacing);">Jury : <span id="current-jury-display"></span></h2>
        <div id="grande-finale-panel" style="max-width: 500px; margin: 0 auto;">
            <p class="jury-notation-intro" style="text-align: center; margin-bottom: 20px;">Choisissez le meilleur candidat pour ce passage.</p>
            <div id="grande-finale-buttons" style="display: flex; flex-direction: column; gap: 12px;"></div>
            <button id="grande-finale-validate" type="button" class="jury-notation-validate" disabled style="margin-top: 20px; width: 100%;">Valider</button>
            <p id="grande-finale-validations-count" style="text-align: center; margin-top: 16px; font-weight: 600; color: var(--text-secondary);">Nombre de validations : 0</p>
        </div>
    `;

    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';

    const container = document.getElementById('grande-finale-buttons');
    const validateBtn = document.getElementById('grande-finale-validate');
    const countEl = document.getElementById('grande-finale-validations-count');
    let selectedGrandeFinaleCandidateId = null;
    let grandeFinaleLocked = false;
    let finaleJuries = [];
    let validationCountsByJury = {}; // juryId -> nombre de votes (score1) pour ce tour
    let minValidationCount = 0;
    let currentJuryValidationCount = 0;
    let finaleCountsReady = false; // On ne valide pas tant qu'on n'a pas agrégé au moins une fois

    finaleCandidates.forEach(c => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'jury-tab-btn';
        btn.style.cssText = 'padding: 14px 20px; font-size: 1.05em; text-align: center; border-radius: 8px; border: 2px solid var(--border-color); background: var(--input-bg); color: #000; cursor: pointer;';
        btn.textContent = c.name || c.id;
        btn.dataset.candidateId = c.id;
        btn.addEventListener('click', () => {
            if (grandeFinaleLocked) return;
            selectedGrandeFinaleCandidateId = c.id;
            container.querySelectorAll('button[data-candidate-id]').forEach(b => {
                b.classList.remove('active');
                b.style.background = 'var(--input-bg)';
                b.style.borderColor = 'var(--border-color)';
                b.style.color = '#000';
            });
            btn.classList.add('active');
            btn.style.background = 'var(--primary-color)';
            btn.style.borderColor = 'var(--primary-color)';
            btn.style.color = '#fff';
                refreshGrandeFinaleValidationState();
        });
        container.appendChild(btn);
    });

    function refreshGrandeFinaleValidationState() {
        const selectedOk = !!selectedGrandeFinaleCandidateId;
        const stepOk = finaleCountsReady && currentJuryValidationCount === minValidationCount;
        validateBtn.disabled = grandeFinaleLocked || !selectedOk || !stepOk;
        if (countEl) countEl.textContent = 'Nombre de validations : ' + (currentJuryValidationCount || 0);
    }

    async function loadFinaleJuriesConfig() {
        try {
            const accountsSnap = await getDocs(collection(db, "accounts"));
            finaleJuries = [];
            accountsSnap.forEach(docSnap => {
                const data = docSnap.data();
                const rounds = data.rounds || [];
                if (Array.isArray(rounds) && rounds.includes(roundId)) {
                    finaleJuries.push({
                        id: docSnap.id,
                        name: data.name || docSnap.id
                    });
                }
            });
            // Initialiser à 0 (mais on n'active pas tant qu'on n'a pas agrégé via onSnapshot)
            validationCountsByJury = {};
            finaleJuries.forEach(j => { validationCountsByJury[j.id] = 0; });
            minValidationCount = 0;
            currentJuryValidationCount = validationCountsByJury[currentJuryName] || 0;
            refreshGrandeFinaleValidationState();
        } catch (e) {
            console.error('Erreur chargement jurys grande finale:', e);
        }
    }

    await loadFinaleJuriesConfig();

    // Agrégation temps réel des votes par jury sur ce tour :
    // règle : on autorise une nouvelle validation uniquement si le jury courant a le même nombre de validations que le minimum des jurys.
    const qFinaleScores = query(
        collection(db, "scores"),
        where("roundId", "==", roundId)
    );
    onSnapshot(qFinaleScores, (scoresSnap) => {
        const counts = {};
        // Inclure tous les jurys de ce tour (même ceux qui ont 0 votes) => étape synchronisée.
        finaleJuries.forEach(j => { counts[j.id] = 0; });

        scoresSnap.forEach(docSnap => {
            const data = docSnap.data();
            const juryId = data.juryId || data.juryName;
            if (!juryId) return;
            const vRaw = data.score1;
            const v = (typeof vRaw === 'number') ? vRaw : (parseInt(vRaw, 10) || 0);
            if (counts[juryId] == null) counts[juryId] = 0;
            counts[juryId] += v;
        });

        validationCountsByJury = counts;
        const values = Object.values(counts);
        minValidationCount = values.length ? Math.min(...values) : 0;
        currentJuryValidationCount = counts[currentJuryName] || 0;
        finaleCountsReady = true;
        refreshGrandeFinaleValidationState();
    });

    async function updateGrandeFinaleCounter() {
        try {
            const q = query(
                collection(db, "scores"),
                where("juryId", "==", currentJuryName),
                where("roundId", "==", roundId)
            );
            const snap = await getDocs(q);
            let total = 0;
            snap.docs.forEach(d => {
                const v = d.data().score1;
                if (typeof v === 'number' && Number.isFinite(v)) total += v;
                else if (typeof v === 'string' && v !== '-' && v !== '') total += parseInt(v, 10) || 0;
            });
            if (countEl) countEl.textContent = 'Nombre de validations : ' + total;
        } catch (e) {
            if (countEl) countEl.textContent = 'Nombre de validations : —';
        }
    }
    window.updateGrandeFinaleCounter = updateGrandeFinaleCounter;

    validateBtn.addEventListener('click', async () => {
        if (grandeFinaleLocked) return;
        if (!selectedGrandeFinaleCandidateId) return;
        if (!finaleCountsReady || currentJuryValidationCount !== minValidationCount) {
            if (typeof customAlert === 'function') await customAlert('Attendez que tous les autres jurys aient validé le même nombre de fois.');
            else alert('Attendez que tous les autres jurys aient validé le même nombre de fois.');
            return;
        }
        const candidateId = selectedGrandeFinaleCandidateId;
        try {
            const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
            const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
            const docId = `gf_${currentJuryName}_${candidateId}_${roundId}`;
            const ref = doc(db, "scores", docId);
            const existing = await getDoc(ref);
            if (!existing.exists()) {
                await setDoc(ref, {
                    juryId: currentJuryName,
                    juryName,
                    candidateId,
                    roundId,
                    score1: 1,
                    score2: 0,
                    timestamp: new Date()
                });
            } else {
                await updateDoc(ref, {
                    score1: increment(1),
                    timestamp: new Date()
                });
            }
            selectedGrandeFinaleCandidateId = null;
            container.querySelectorAll('button[data-candidate-id]').forEach(b => {
                b.classList.remove('active');
                b.style.background = 'var(--input-bg)';
                b.style.borderColor = 'var(--border-color)';
                b.style.color = '#000';
            });
            validateBtn.disabled = true;
            await updateGrandeFinaleCounter();
            if (typeof customAlert === 'function') await customAlert('✓ Vote enregistré (+1 point pour ce candidat).');
            else alert('✓ Vote enregistré (+1 point pour ce candidat).');
        } catch (e) {
            console.error(e);
            if (typeof customAlert === 'function') await customAlert('Erreur lors de l\'enregistrement : ' + (e.message || e));
            else alert('Erreur lors de l\'enregistrement.');
        }
    });

    await updateGrandeFinaleCounter();
    initTheme();

    // Vérifier si le classement finale est verrouillé (bloque les votes)
    try {
        const lockRef = doc(db, "config", "finale_lock");
        const lockSnap = await getDoc(lockRef);
        grandeFinaleLocked = lockSnap.exists() && lockSnap.data().locked === true;
        const applyLockState = (locked) => {
            grandeFinaleLocked = locked;
            container.querySelectorAll('button[data-candidate-id]').forEach(b => {
                b.disabled = locked;
                b.style.opacity = locked ? '0.6' : '1';
                b.style.cursor = locked ? 'not-allowed' : 'pointer';
            });
            refreshGrandeFinaleValidationState();
            const intro = document.querySelector('#grande-finale-panel .jury-notation-intro');
            if (intro) {
                intro.textContent = locked
                    ? 'Le classement finale est verrouillé : aucun nouveau vote n’est accepté.'
                    : 'Choisissez le meilleur candidat pour ce passage.';
            }
        };
        applyLockState(grandeFinaleLocked);
        onSnapshot(lockRef, (snap) => {
            const isLocked = snap.exists() && snap.data().locked === true;
            applyLockState(isLocked);
        });
    } catch (e) {
        console.warn('Impossible de lire le verrouillage finale', e);
    }
}

function escapeJuryHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

function juryUiButtonValues(crit) {
    if (crit.scale === 'binary') return ['0', '1'];
    if (crit.scale === 'step5from0' || (crit.scale === 'step5' && crit.allowZero)) {
        return ['0', '5', '10', '15', '20'];
    }
    if (crit.scale === 'step5') return ['5', '10', '15', '20'];
    const max = Number(crit.rangeMax) || 20;
    if (max <= 6) return Array.from({ length: max + 1 }, (_, i) => String(i));
    return ['5', '10', '15', String(max)];
}

function juryUiWidgetHtml(crit, tabId, candNum) {
    const field = crit.field || 'score1';
    const max = crit.scale === 'rangeCustom' ? (Number(crit.rangeMax) || 10) : (crit.scale === 'binary' ? 1 : 20);
    const key = `${tabId}__${candNum}__${field}`;
    if (crit.widget === 'slider') {
        return `<div class="duel-score-input-wrap">
            <div class="duel-slider-row">
                <span class="duel-slider-endcap">0</span>
                <input type="range" min="0" max="${max}" value="0" class="duel-range-input" data-juryui-field="${escapeJuryHtml(field)}" data-juryui-cand="${candNum}" data-juryui-tab="${escapeJuryHtml(tabId)}">
                <span class="duel-slider-endcap">${max}</span>
                <input type="number" min="0" max="${max}" value="" placeholder="0" class="duel-num-input" data-juryui-num="${escapeJuryHtml(key)}">
            </div>
        </div>`;
    }
    const vals = juryUiButtonValues(crit);
    const elBtn = crit.allowEL ? `<button type="button" class="score-btn eliminated" data-juryui-val="EL" data-juryui-field="${escapeJuryHtml(field)}" data-juryui-cand="${candNum}" data-juryui-tab="${escapeJuryHtml(tabId)}">Éliminé</button>` : '';
    const colCount = Math.max(1, vals.length + (crit.allowEL ? 1 : 0));
    return `<div class="score-grid score-grid-fill" style="--score-cols:${colCount};grid-template-columns:repeat(${colCount},minmax(0,1fr));">${vals.map(v => `<button type="button" class="score-btn" data-juryui-val="${escapeJuryHtml(v)}" data-juryui-field="${escapeJuryHtml(field)}" data-juryui-cand="${candNum}" data-juryui-tab="${escapeJuryHtml(tabId)}">${escapeJuryHtml(v)}</button>`).join('')}${elBtn}</div>`;
}

function remainingCandidatesForRound(roundId) {
    return (CANDIDATES || []).filter(c => c.tour === roundId && c.status !== 'Elimine' && String(c.status || '').toLowerCase() !== 'reset');
}

function allActiveCandidates() {
    return (CANDIDATES || []).filter(c => c.status !== 'Elimine' && String(c.status || '').toLowerCase() !== 'reset');
}

function hashSeed(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function seededShuffle(list, seedStr) {
    const arr = list.slice();
    let s = hashSeed(seedStr);
    for (let i = arr.length - 1; i > 0; i--) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const j = s % (i + 1);
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
    }
    return arr;
}

function choixColumnCounts(n) {
    const total = Math.max(0, parseInt(n, 10) || 0);
    if (total <= 0) return [];
    const cols = total <= 3 ? 1 : total <= 6 ? 2 : 3;
    const counts = Array(cols).fill(0);
    let left = total;
    for (let i = 0; i < cols && left > 0; i++) {
        const take = Math.min(3, left);
        counts[i] = take;
        left -= take;
    }
    let i = 0;
    while (left > 0) {
        counts[i % cols] += 1;
        left -= 1;
        i += 1;
    }
    return counts;
}

function pickChoixCandidates(tab, roundId) {
    const source = tab.personSource || 'top';
    const n = Math.max(1, Math.min(30, parseInt(tab.personCount, 10) || 3));
    const byId = (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    const onRound = remainingCandidatesForRound(roundId).sort(byId);
    const remaining = allActiveCandidates().sort(byId);
    if (source === 'all') return onRound.length ? onRound : remaining;
    if (source === 'remaining') return remaining.length ? remaining : onRound;
    const pool = remaining.length ? remaining : onRound;
    if (source === 'random') return seededShuffle(pool, String(roundId) + ':' + (tab.id || 'choix')).slice(0, Math.min(n, pool.length));
    return pool.slice(0, Math.min(n, pool.length));
}

function renderJuryUiChoixTabHtml(tab, ui) {
    const intro = tab.intro || 'Choisissez le meilleur candidat pour ce passage.';
    return `<div class="jury-notation-card" style="max-width:760px;margin:0 auto;">
        <p class="jury-notation-intro">${escapeJuryHtml(intro)}</p>
        <div id="juryui-choix-buttons-${escapeJuryHtml(tab.id)}" class="choix-buttons-grid"></div>
        <button type="button" class="jury-notation-validate" id="juryui-choix-validate-${escapeJuryHtml(tab.id)}" disabled style="margin-top:20px;">${escapeJuryHtml(ui.validateLabel || 'Valider')}</button>
        <p id="juryui-choix-count-${escapeJuryHtml(tab.id)}" style="text-align:center;margin-top:12px;font-weight:600;color:var(--text-secondary);">Nombre de validations : 0</p>
    </div>`;
}

async function bindJuryUiChoixTab(tab) {
    const tabId = tab.id;
    const roundId = activeRoundId || 'round1';
    const container = document.getElementById('juryui-choix-buttons-' + tabId);
    const validateBtn = document.getElementById('juryui-choix-validate-' + tabId);
    const countEl = document.getElementById('juryui-choix-count-' + tabId);
    if (!container || !validateBtn) return;
    if (!CANDIDATES.length) {
        try {
            const candSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
            if (candSnap.exists()) CANDIDATES = candSnap.data().candidates || [];
        } catch (e) { console.warn(e); }
    }
    const people = pickChoixCandidates(tab, roundId);
    let selectedId = null;
    container.innerHTML = '';
    if (people.length === 0) {
        container.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Aucun candidat à afficher pour ce choix.</p>';
        return;
    }
    const counts = choixColumnCounts(people.length);
    let p = 0;
    counts.forEach(count => {
        const col = document.createElement('div');
        col.className = 'choix-buttons-col';
        for (let k = 0; k < count; k++) {
            const c = people[p++];
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'choix-person-btn';
            btn.textContent = c.name || c.id;
            btn.dataset.candidateId = c.id;
            btn.addEventListener('click', () => {
                selectedId = c.id;
                container.querySelectorAll('button[data-candidate-id]').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                validateBtn.disabled = false;
            });
            col.appendChild(btn);
        }
        container.appendChild(col);
    });
    async function refreshCount() {
        try {
            const q = query(collection(db, "scores"), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
            const snap = await getDocs(q);
            let total = 0;
            snap.docs.forEach(d => {
                const data = d.data();
                if (data.choixTabId !== tabId) return;
                const v = data.score1;
                if (typeof v === 'number' && Number.isFinite(v)) total += v;
                else if (typeof v === 'string' && v !== '-' && v !== '') total += parseInt(v, 10) || 0;
            });
            if (countEl) countEl.textContent = 'Nombre de validations : ' + total;
        } catch (e) {
            if (countEl) countEl.textContent = 'Nombre de validations : —';
        }
    }
    refreshCount();
    validateBtn.addEventListener('click', async () => {
        if (!selectedId) return;
        try {
            const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
            const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
            const docId = `choix_${tabId}_${currentJuryName}_${selectedId}_${roundId}`.replace(/[^\w-]/g, '_');
            const ref = doc(db, "scores", docId);
            const existing = await getDoc(ref);
            if (!existing.exists()) {
                await setDoc(ref, {
                    juryId: currentJuryName,
                    juryName,
                    candidateId: selectedId,
                    roundId,
                    score1: 1,
                    score2: 0,
                    choixTabId: tabId,
                    timestamp: new Date()
                });
            } else {
                await updateDoc(ref, { score1: increment(1), timestamp: new Date() });
            }
            selectedId = null;
            container.querySelectorAll('button[data-candidate-id]').forEach(b => b.classList.remove('selected'));
            validateBtn.disabled = true;
            await refreshCount();
            if (typeof customAlert === 'function') await customAlert('✓ Vote enregistré (+1 point pour ce candidat).');
        } catch (e) {
            console.error(e);
            if (typeof customAlert === 'function') await customAlert('Erreur lors de l\'enregistrement : ' + (e.message || e));
        }
    });
}

function renderJuryUiNotationTabHtml(tab, ui, candCount) {
    const intro = tab.intro || ui.intro || '';
    const criteria = ensureNotesLayouts(tab.criteria || []);
    const gridRows = notesLayoutGridRows(criteria, true);
    const cards = Array.from({ length: candCount }, (_, idx) => {
        const n = idx + 1;
        const title = n === 1 ? (ui.cardTitle1 || 'Candidat') : (ui.cardTitle2 || 'Candidat 2');
        const cells = criteria.map(crit => {
            const L = clampNotesLayout(crit.layout);
            return `<div class="notes-layout-item" data-juryui-item="${escapeJuryHtml(tab.id)}-${n}-${escapeJuryHtml(crit.field || '')}" style="grid-column:${L.col} / span ${L.w};grid-row:${L.row} / span ${L.h};">
                <div class="notes-layout-item-title">${escapeJuryHtml(crit.name)}${crit.coefficient && Number(crit.coefficient) !== 1 ? ' (Coefficient ×' + crit.coefficient + ')' : ''}</div>
                <div class="control-group">
                    <label>${escapeJuryHtml(crit.name)}${crit.coefficient && Number(crit.coefficient) !== 1 ? ' (Coefficient ×' + crit.coefficient + ')' : ''}</label>
                    ${juryUiWidgetHtml(crit, tab.id, n)}
                    <p class="selection-info" data-juryui-display="${escapeJuryHtml(tab.id)}-${n}-${escapeJuryHtml(crit.field || '')}">Note : -</p>
                </div>
            </div>`;
        }).join('');
        return `<div class="jury-notation-card">
            <label class="card-title">${escapeJuryHtml(title)}</label>
            <select id="juryui-sel-${escapeJuryHtml(tab.id)}-${n}" data-juryui-sel="${n}" data-juryui-tab="${escapeJuryHtml(tab.id)}">
                <option value="">-- Choisir --</option>
            </select>
            <div class="notes-layout-board rows-${gridRows}">
                <div class="notes-layout-grid">${cells}</div>
            </div>
        </div>`;
    }).join('');
    return `<p class="jury-notation-intro">${escapeJuryHtml(intro)}</p>
        <div class="jury-notation-cols" style="${candCount === 1 ? 'grid-template-columns:1fr;' : ''}">${cards}</div>`;
}

let lastJuryUi = null;
const juryUiTouched = {};

function markJuryUiTouched(tabId, candidateId) {
    if (!tabId || !candidateId) return;
    if (!juryUiTouched[tabId]) juryUiTouched[tabId] = new Set();
    juryUiTouched[tabId].add(String(candidateId));
}

function tabNotesAreComplete(tab, scores) {
    const criteria = (tab && tab.criteria) || [];
    if (!criteria.length) return false;
    const draft = {};
    criteria.forEach(c => {
        const field = c.field || '';
        const val = scores ? scores[field] : null;
        if (val != null && val !== '' && val !== '-') draft[field] = String(val);
    });
    const locked = fieldsLockedByEl(criteria, draft);
    return criteria.every(c => {
        const field = c.field || '';
        if (locked.has(field)) return true;
        const v = draft[field];
        return v != null && v !== '' && v !== '-';
    });
}

function tabNotesAreStarted(tab, scores) {
    const criteria = (tab && tab.criteria) || [];
    return criteria.some(c => {
        const v = scores ? scores[c.field || ''] : null;
        return v != null && v !== '' && v !== '-';
    });
}

function juryUiCandidateStatus(tab, candidateId, scores, selectedIds) {
    if (!tab || !candidateId) return '';
    if (tabNotesAreComplete(tab, scores)) return 'done';
    const selected = (selectedIds || []).some(id => String(id) === String(candidateId));
    const touched = !!(juryUiTouched[tab.id] && juryUiTouched[tab.id].has(String(candidateId)));
    if (selected || touched || tabNotesAreStarted(tab, scores)) return 'todo';
    return '';
}

function formatJuryUiOptionText(base, status) {
    if (status === 'done') return '✓  ' + base + '   (terminé)';
    return base;
}

function applyCandidateOptionStatus(opt, status) {
    if (!opt) return;
    opt.classList.remove('cand-done', 'cand-todo');
    opt.style.color = '';
    opt.style.fontWeight = '';
    opt.style.background = '';
    const raw = opt.getAttribute('data-base-label') || opt.textContent;
    opt.setAttribute('data-base-label', raw.replace(/^[✓●]\s+/, '').replace(/\s+\((terminé|à finir)\)$/, ''));
    const label = opt.getAttribute('data-base-label');
    opt.textContent = formatJuryUiOptionText(label, status);
    if (status === 'done') {
        opt.classList.add('cand-done');
        opt.style.color = '#9ca3af';
        opt.style.fontWeight = '500';
        opt.style.background = '#f3f4f6';
    } else if (status === 'todo') {
        opt.classList.add('cand-todo');
        opt.style.color = '#c0392b';
        opt.style.fontWeight = '600';
    }
}

async function loadJuryUiScoresByCandidate() {
    const map = {};
    if (!currentJuryName) return map;
    const q = query(collection(db, "scores"), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
    const snap = await getDocs(q);
    snap.docs.forEach(d => {
        const data = d.data();
        if (data.candidateId) map[data.candidateId] = data;
    });
    return map;
}

function paintJuryUiSelectStatus(sel, tab, scoreMap) {
    if (!sel) return;
    const selectedIds = [];
    document.querySelectorAll(`select[data-juryui-tab="${sel.getAttribute('data-juryui-tab')}"]`).forEach(s => {
        if (s.value) selectedIds.push(s.value);
    });
    const selectedId = sel.value;
    const statusSel = selectedId ? juryUiCandidateStatus(tab, selectedId, scoreMap[selectedId] || {}, selectedIds) : '';
    sel.classList.remove('cand-done', 'cand-todo');
    if (statusSel) sel.classList.add(statusSel === 'done' ? 'cand-done' : 'cand-todo');
    sel.querySelectorAll('option[value]').forEach(opt => {
        if (!opt.value) {
            applyCandidateOptionStatus(opt, '');
            return;
        }
        applyCandidateOptionStatus(opt, juryUiCandidateStatus(tab, opt.value, scoreMap[opt.value] || {}, selectedIds));
    });
}

async function fillJuryUiSelects() {
    const filtered = CANDIDATES.filter(c => c.tour === (activeRoundId || 'round1'));
    const sorted = [...filtered].sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
    const scoreMap = await loadJuryUiScoresByCandidate();
    const tabs = (lastJuryUi && lastJuryUi.tabs) || [];
    document.querySelectorAll('select[data-juryui-sel]').forEach(sel => {
        const cur = sel.value;
        const tab = tabs.find(t => t.id === sel.getAttribute('data-juryui-tab'));
        const selectedIds = cur ? [cur] : [];
        sel.innerHTML = '<option value="">-- Choisir --</option>' + sorted.map(c => {
            const status = juryUiCandidateStatus(tab, c.id, scoreMap[c.id] || {}, selectedIds);
            const base = `${c.id} - ${c.name || c.id}`;
            const cls = status === 'done' ? 'cand-done' : (status === 'todo' ? 'cand-todo' : '');
            const style = status === 'done'
                ? 'color:#9ca3af;font-weight:500;background:#f3f4f6'
                : (status === 'todo' ? 'color:#c0392b;font-weight:600' : '');
            return `<option value="${c.id}" class="${cls}" data-base-label="${escapeJuryHtml(base)}" style="${style}">${escapeJuryHtml(formatJuryUiOptionText(base, status))}</option>`;
        }).join('');
        if (cur) sel.value = cur;
        paintJuryUiSelectStatus(sel, tab, scoreMap);
    });
}

function showJuryUiInterface(ui) {
    lastJuryUi = ui;
    const scoringPage = document.getElementById('scoring-page');
    if (!scoringPage) return;
    const candCount = Number(ui.candidateCount) === 2 ? 2 : 1;
    const tabs = ui.tabs || [];
    const showBar = !!(ui.showTabsBar && tabs.length);
    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()"><span></span><span></span><span></span></div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()"><div class="toggle-slider"></div></div>
                </div>
                <div class="menu-item" onclick="refreshCandidateList()">🔄 Rafraîchir la liste</div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        <h2 style="text-align: center; margin-bottom: var(--spacing);">Jury: <span id="current-jury-display"></span></h2>
        <div class="jury-tabs-bar" style="${showBar ? '' : 'display:none;'}">
            ${tabs.map((t, i) => `<button type="button" class="jury-tab-btn ${i === 0 ? 'active' : ''}" data-jury-tab="${escapeJuryHtml(t.id)}" data-tab-type="${escapeJuryHtml(t.type || 'notation')}">${escapeJuryHtml(t.name || 'Onglet')}</button>`).join('')}
        </div>
        <div class="jury-ui-body">
        ${tabs.map((t, i) => {
            let inner = '';
            if (t.type === 'duels') {
                inner = `<p id="jury-duels-message" style="text-align:center;color:var(--text-secondary);">Chargement des duels…</p><div id="jury-duels-list" style="display:none;"></div>`;
            } else if (t.type === 'classement') {
                inner = `<p style="text-align:center;color:var(--text-secondary);margin-bottom:15px;">Votre classement personnel : 5 premières positions (1 à 5).</p>
                    <table id="jury-mon-classement-table" style="width:100%;border-collapse:collapse;">
                        <thead><tr style="background:var(--neutral-color);color:white;"><th style="padding:12px;text-align:center;">Position</th><th style="padding:12px;text-align:left;">Candidat</th></tr></thead>
                        <tbody id="jury-mon-classement-body"></tbody>
                    </table>`;
            } else if (t.type === 'choix') {
                inner = renderJuryUiChoixTabHtml(t, ui);
            } else {
                inner = renderJuryUiNotationTabHtml(t, ui, candCount);
            }
            return `<div id="jury-tab-${escapeJuryHtml(t.id)}" class="jury-tab-content ${i === 0 ? 'active' : ''}">${inner}</div>`;
        }).join('')}
        </div>
        ${tabs.map((t) => {
            if (t.type && t.type !== 'notation') return '';
            return `<div class="jury-notation-validate-wrap${t.id === tabs[0].id ? ' is-active' : ''}" data-validate-for="${escapeJuryHtml(t.id)}">
                <button type="button" class="jury-notation-validate" id="juryui-validate-${escapeJuryHtml(t.id)}" disabled>${escapeJuryHtml(ui.validateLabel || 'Valider')}</button>
            </div>`;
        }).join('')}
    `;
    const juryDisplay = document.getElementById('current-jury-display');
    if (juryDisplay) juryDisplay.textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    initTheme();
    setupJuryTabs();
    fillJuryUiSelects();
    tabs.forEach(tab => {
        if (tab.type === 'notation' || !tab.type) bindJuryUiNotationTab(tab, candCount);
        if (tab.type === 'choix') bindJuryUiChoixTab(tab);
        if (tab.type === 'duels') renderJuryDuelsPanel();
        if (tab.type === 'classement') renderJuryMonClassementPanel();
    });
}

const juryUiDraft = {};

function juryUiDraftKey(tabId, candNum) {
    return tabId + ':' + candNum;
}

function fieldsLockedByEl(criteria, draft) {
    const locked = new Set();
    let lockRest = false;
    (criteria || []).forEach(c => {
        const field = c.field || '';
        if (lockRest) locked.add(field);
        if (c.allowEL && c.elLocksNext && String(draft[field]) === 'EL') lockRest = true;
    });
    return locked;
}

function applyJuryUiElLocks(tab, candNum) {
    const criteria = tab.criteria || [];
    const tabId = tab.id;
    const key = juryUiDraftKey(tabId, candNum);
    const draft = juryUiDraft[key] || {};
    const locked = fieldsLockedByEl(criteria, draft);
    const prev = applyJuryUiElLocks._prev || {};
    const prevLocked = prev[key] || new Set();
    criteria.forEach(c => {
        const field = c.field || '';
        const isLocked = locked.has(field);
        const item = document.querySelector(`[data-juryui-item="${tabId}-${candNum}-${field}"]`);
        if (item) item.classList.toggle('is-el-locked', isLocked);
        document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${candNum}"][data-juryui-field="${field}"]`).forEach(b => {
            b.disabled = isLocked;
        });
        const slider = document.querySelector(`input[type="range"][data-juryui-tab="${tabId}"][data-juryui-cand="${candNum}"][data-juryui-field="${field}"]`);
        const num = slider?.parentElement?.querySelector('input[type="number"]');
        if (slider) slider.disabled = isLocked;
        if (num) num.disabled = isLocked;
        const display = document.querySelector(`[data-juryui-display="${tabId}-${candNum}-${field}"]`);
        if (isLocked) {
            draft[field] = 'EL';
            const fieldBtns = document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${candNum}"][data-juryui-field="${field}"]`);
            let hasElBtn = false;
            fieldBtns.forEach(b => {
                const isEl = b.getAttribute('data-juryui-val') === 'EL';
                if (isEl) hasElBtn = true;
                b.classList.toggle('selected', isEl);
            });
            // Note sans bouton EL (option décochée) : aucune sélection visuelle, libellé Éliminé
            if (!hasElBtn) fieldBtns.forEach(b => b.classList.remove('selected'));
            if (slider) slider.value = 0;
            if (num) num.value = '';
            if (display) display.textContent = 'Note : Éliminé';
        } else if (prevLocked.has(field) && (String(draft[field]) === 'EL' || String(draft[field]) === '0')) {
            delete draft[field];
            document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${candNum}"][data-juryui-field="${field}"]`).forEach(b => b.classList.remove('selected'));
            if (slider) slider.value = 0;
            if (num) num.value = '';
            if (display) display.textContent = 'Note : -';
        }
    });
    juryUiDraft[key] = draft;
    applyJuryUiElLocks._prev = prev;
    applyJuryUiElLocks._prev[key] = locked;
}

function bindJuryUiNotationTab(tab, candCount) {
    const tabId = tab.id;
    const criteria = tab.criteria || [];
    const checkOk = () => {
        const btn = document.getElementById('juryui-validate-' + tabId);
        if (!btn) return;
        let ok = true;
        for (let n = 1; n <= candCount; n++) {
            const sel = document.getElementById(`juryui-sel-${tabId}-${n}`);
            const draft = juryUiDraft[juryUiDraftKey(tabId, n)] || {};
            const locked = fieldsLockedByEl(criteria, draft);
            if (!sel || !sel.value) { ok = false; break; }
            if (criteria.some(c => {
                const field = c.field || '';
                if (locked.has(field)) return false;
                return draft[field] == null || draft[field] === '';
            })) { ok = false; break; }
        }
        const id1 = document.getElementById(`juryui-sel-${tabId}-1`)?.value;
        const id2 = document.getElementById(`juryui-sel-${tabId}-2`)?.value;
        if (candCount === 2 && id1 && id2 && id1 === id2) ok = false;
        btn.disabled = !ok;
        for (let n = 1; n <= candCount; n++) {
            const sel = document.getElementById(`juryui-sel-${tabId}-${n}`);
            if (!sel || !sel.value) {
                if (sel) { sel.classList.remove('cand-done', 'cand-todo'); }
                continue;
            }
            const draft = juryUiDraft[juryUiDraftKey(tabId, n)] || {};
            const status = tabNotesAreComplete(tab, draft) ? 'done' : 'todo';
            sel.classList.toggle('cand-done', status === 'done');
            sel.classList.toggle('cand-todo', status === 'todo');
            applyCandidateOptionStatus(sel.querySelector(`option[value="${CSS.escape(sel.value)}"]`), status);
        }
    };
    for (let n = 1; n <= candCount; n++) {
        const sel = document.getElementById(`juryui-sel-${tabId}-${n}`);
        if (!sel) continue;
        sel.addEventListener('change', async function() {
            const candidateId = this.value;
            const key = juryUiDraftKey(tabId, n);
            juryUiDraft[key] = {};
            if (!candidateId) { checkOk(); return; }
            markJuryUiTouched(tabId, candidateId);
            const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
            const snap = await getDocs(q);
            const scores = snap.docs[0]?.data() || {};
            criteria.forEach(crit => {
                const field = crit.field || 'score1';
                const val = scores[field];
                if (val != null && val !== '' && val !== '-') {
                    juryUiDraft[key][field] = String(val);
                    const display = document.querySelector(`[data-juryui-display="${tabId}-${n}-${field}"]`);
                    if (display) display.textContent = 'Note : ' + (val === 'EL' ? 'Éliminé' : val);
                    const slider = document.querySelector(`input[type="range"][data-juryui-tab="${tabId}"][data-juryui-cand="${n}"][data-juryui-field="${field}"]`);
                    const num = slider?.parentElement?.querySelector('input[type="number"]');
                    if (slider && val !== 'EL') { slider.value = val; if (num) num.value = val; }
                    document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${n}"][data-juryui-field="${field}"]`).forEach(b => {
                        b.classList.toggle('selected', b.getAttribute('data-juryui-val') === String(val));
                    });
                }
            });
            applyJuryUiElLocks(tab, n);
            checkOk();
            fillJuryUiSelects();
        });
    }
    document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"]`).forEach(btn => {
        btn.addEventListener('click', () => {
            const field = btn.getAttribute('data-juryui-field');
            const cand = btn.getAttribute('data-juryui-cand');
            const val = btn.getAttribute('data-juryui-val');
            const key = juryUiDraftKey(tabId, cand);
            juryUiDraft[key] = juryUiDraft[key] || {};
            juryUiDraft[key][field] = val;
            document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${cand}"][data-juryui-field="${field}"]`).forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            const display = document.querySelector(`[data-juryui-display="${tabId}-${cand}-${field}"]`);
            if (display) display.textContent = 'Note : ' + (val === 'EL' ? 'Éliminé' : val);
            applyJuryUiElLocks(tab, cand);
            checkOk();
        });
    });
    document.querySelectorAll(`input[type="range"][data-juryui-tab="${tabId}"]`).forEach(slider => {
        const num = slider.parentElement?.querySelector('input[type="number"]');
        const sync = (v) => {
            const n = Math.max(Number(slider.min), Math.min(Number(slider.max), parseInt(v, 10)));
            if (isNaN(n)) return;
            slider.value = n;
            if (num) num.value = n;
            const field = slider.getAttribute('data-juryui-field');
            const cand = slider.getAttribute('data-juryui-cand');
            const key = juryUiDraftKey(tabId, cand);
            juryUiDraft[key] = juryUiDraft[key] || {};
            juryUiDraft[key][field] = String(n);
            const display = document.querySelector(`[data-juryui-display="${tabId}-${cand}-${field}"]`);
            if (display) display.textContent = 'Note : ' + n;
            applyJuryUiElLocks(tab, cand);
            checkOk();
        };
        slider.addEventListener('input', () => sync(slider.value));
        if (num) num.addEventListener('input', () => sync(num.value));
    });
    const validateBtn = document.getElementById('juryui-validate-' + tabId);
    if (validateBtn) {
        validateBtn.addEventListener('click', async () => {
            const roundId = activeRoundId || 'round1';
            const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
            const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
            const savedIds = [];
            for (let n = 1; n <= candCount; n++) {
                const sel = document.getElementById(`juryui-sel-${tabId}-${n}`);
                const candidateId = sel && sel.value;
                const draft = juryUiDraft[juryUiDraftKey(tabId, n)] || {};
                if (!candidateId) continue;
                savedIds.push(candidateId);
                const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
                const existing = await getDocs(q);
                const prev = existing.empty ? {} : existing.docs[0].data();
                const data = { ...prev, juryId: currentJuryName, juryName, candidateId, roundId, ...draft, timestamp: new Date() };
                if (!existing.empty) {
                    if (existing.docs.length > 1) { for (let i = 1; i < existing.docs.length; i++) await deleteDoc(doc(db, "scores", existing.docs[i].id)); }
                    await setDoc(doc(db, "scores", existing.docs[0].id), data);
                } else {
                    await addDoc(collection(db, "scores"), data);
                }
            }
            criteria.forEach(crit => {
                const field = crit.field || 'score1';
                for (let n = 1; n <= candCount; n++) {
                    juryUiDraft[juryUiDraftKey(tabId, n)] = {};
                    const sel = document.getElementById(`juryui-sel-${tabId}-${n}`);
                    if (sel) sel.value = '';
                    document.querySelectorAll(`button.score-btn[data-juryui-tab="${tabId}"][data-juryui-cand="${n}"][data-juryui-field="${field}"]`).forEach(b => b.classList.remove('selected'));
                    const slider = document.querySelector(`input[type="range"][data-juryui-tab="${tabId}"][data-juryui-cand="${n}"][data-juryui-field="${field}"]`);
                    const num = slider?.parentElement?.querySelector('input[type="number"]');
                    if (slider) slider.value = 0;
                    if (num) num.value = '';
                    const display = document.querySelector(`[data-juryui-display="${tabId}-${n}-${field}"]`);
                    if (display) display.textContent = 'Note : -';
                }
            });
            checkOk();
            await fillJuryUiSelects();
            savedIds.forEach(id => setTimeout(() => checkAndQualifyCandidateFromJury(id), 400));
            await customAlert('✓ La notation a été enregistrée.');
        });
    }
}

function isIndividualNotationRound() {
    return activeRoundType === 'Notation individuelle' || activeRoundType === 'Normal';
}

function isSingleCandidateNotation() {
    return activeRoundType === 'Petite finale' || isIndividualNotationRound();
}

/**
 * Interface pour Notation Individuelle (standard) — avec onglets Notation | Duels | Mon classement
 */
function showNotationInterface() {
    const scoringPage = document.getElementById('scoring-page');
    
    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()">
                <span></span>
                <span></span>
                <span></span>
            </div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()">
                        <div class="toggle-slider"></div>
                    </div>
                </div>
                <div class="menu-item" onclick="refreshCandidateList()">🔄 Rafraîchir la liste</div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        <h2 style="text-align: center; margin-bottom: var(--spacing);">Jury: <span id="current-jury-display"></span></h2>
        <div class="jury-tabs-bar">
            <button type="button" class="jury-tab-btn active" data-jury-tab="notation">${activeRoundType === 'Petite finale' ? 'Le temps des présentations' : 'Notation'}</button>
            <button type="button" class="jury-tab-btn jury-tab-notation2" data-jury-tab="notation2" style="display: none;">Œuvre contemporaine</button>
            <button type="button" class="jury-tab-btn jury-tab-notation3" data-jury-tab="notation3" style="display: none;">Le temps des discours</button>
            <button type="button" class="jury-tab-btn jury-tab-notation4" data-jury-tab="notation4" style="display: none;">Artefact</button>
            <button type="button" class="jury-tab-btn" data-jury-tab="duels">Gagnants de duel</button>
            <button type="button" class="jury-tab-btn" data-jury-tab="mon-classement">Mon classement</button>
        </div>
        <div id="jury-tab-notation" class="jury-tab-content active">
            <p class="jury-notation-intro">Noter un candidat à la fois : Fond et Forme.</p>
            <div id="jury-notation-cols-main" class="jury-notation-cols">
                <div id="jury-notation-card-1" class="jury-notation-card">
                    <label for="candidate-select-1" class="card-title">Candidat</label>
                    <select id="candidate-select-1">
                        <option value="">-- Choisir --</option>
            </select>
                    <p id="selected-candidate-display-1" class="selection-info">Aucun</p>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Fond / Argumentation (Coefficient ×3)</label>
                        <div class="score-grid" id="grid-fond-1"></div>
                        <p id="display-score-1-fond" class="selection-info">Note Fond : -</p>
        </div>
                    <hr class="jury-notation-sep">
        <div class="control-group">
                        <label>Forme / Éloquence</label>
                        <div class="score-grid" id="grid-forme-1"></div>
                        <p id="display-score-1-forme" class="selection-info">Note Forme : -</p>
        </div>
                </div>
                <div id="jury-notation-card-2" class="jury-notation-card">
                    <label for="candidate-select-2" class="card-title">Candidat 2</label>
                    <select id="candidate-select-2">
                        <option value="">-- Choisir --</option>
                    </select>
                    <p id="selected-candidate-display-2" class="selection-info">Aucun</p>
                    <hr class="jury-notation-sep">
        <div class="control-group">
                        <label>Fond / Argumentation (Coefficient ×3)</label>
                        <div class="score-grid" id="grid-fond-2"></div>
                        <p id="display-score-2-fond" class="selection-info">Note Fond : -</p>
        </div>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Forme / Éloquence</label>
                        <div class="score-grid" id="grid-forme-2"></div>
                        <p id="display-score-2-forme" class="selection-info">Note Forme : -</p>
                    </div>
                </div>
            </div>
            <button id="validate-button" class="jury-notation-validate" disabled>Valider la notation</button>
        </div>
        <div id="jury-tab-notation2" class="jury-tab-content" style="display: none;">
            <div class="jury-notation-cols">
                <div class="jury-notation-card">
                    <label for="candidate-select-1b" class="card-title">Candidat</label>
                    <select id="candidate-select-1b">
                        <option value="">-- Choisir --</option>
                    </select>
                    <p id="selected-candidate-display-1b" class="selection-info">Aucun</p>
                    <p class="jury-notation-intro">Œuvre contemporaine — Une note : note globale du discours.</p>
                    <hr class="jury-notation-sep">
                    <div id="œuvre-notes-wrapper-2" class="œuvre-notes-wrapper"></div>
                    <div id="grid-fond-1b" style="display: none;"></div>
                    <div id="grid-forme-1b" style="display: none;"></div>
                </div>
            </div>
            <button id="validate-button-2" class="jury-notation-validate" disabled>Valider la notation</button>
        </div>
        <div id="jury-tab-notation3" class="jury-tab-content" style="display: none;">
            <div class="jury-notation-cols">
                <div class="jury-notation-card">
                    <label for="candidate-select-1c" class="card-title">Candidat</label>
                    <select id="candidate-select-1c">
                        <option value="">-- Choisir --</option>
                    </select>
                    <p id="selected-candidate-display-1c" class="selection-info">Aucun</p>
                    <p class="jury-notation-intro">Le temps des discours — Trois notes : note globale du discours, note de fond, note critère spécifique.</p>
                    <p id="jury-critere-assigne" class="selection-info" style="font-weight: 600; margin-top: 4px; display: none;"></p>
                    <hr class="jury-notation-sep">
                    <div id="œuvre-notes-wrapper-3" class="œuvre-notes-wrapper"></div>
                    <div id="grid-fond-1c" style="display: none;"></div>
                    <div id="grid-forme-1c" style="display: none;"></div>
                </div>
            </div>
            <button id="validate-button-3" class="jury-notation-validate" disabled>Valider la notation</button>
        </div>
        <div id="jury-tab-notation4" class="jury-tab-content" style="display: none;">
            <div class="jury-notation-cols">
                <div class="jury-notation-card">
                    <label for="candidate-select-1d" class="card-title">Candidat</label>
                    <select id="candidate-select-1d">
                        <option value="">-- Choisir --</option>
                    </select>
                    <p id="selected-candidate-display-1d" class="selection-info">Aucun</p>
                    <p class="jury-notation-intro">Artefact — Une note : note de fond.</p>
                    <hr class="jury-notation-sep">
                    <div id="œuvre-notes-wrapper-4" class="œuvre-notes-wrapper"></div>
                </div>
            </div>
            <button id="validate-button-4" class="jury-notation-validate" disabled>Valider la notation</button>
        </div>
        <div id="jury-tab-duels" class="jury-tab-content">
            <p id="jury-duels-message" style="text-align: center; color: var(--text-secondary);">Chargement des duels…</p>
            <div id="jury-duels-list" style="display: none;"></div>
        </div>
        <div id="jury-tab-mon-classement" class="jury-tab-content">
            <p style="text-align: center; color: var(--text-secondary); margin-bottom: 15px;">Votre classement personnel : 5 premières positions (1 à 5). Chaque menu propose tous les candidats ; si vous placez un candidat à une autre position, son ancienne position se vide.</p>
            <table id="jury-mon-classement-table" style="width: 100%; border-collapse: collapse;">
                <thead><tr style="background: var(--neutral-color); color: white;"><th style="padding: 12px; text-align: center;">Position</th><th style="padding: 12px; text-align: left;">Candidat</th></tr></thead>
                <tbody id="jury-mon-classement-body"></tbody>
            </table>
        </div>
    `;
    setupJuryTabs();
    // Petite finale : onglets Notation 2 et Notation 3 visibles, pas d'onglet "Gagnants de duel"
    const tabsBar = document.querySelector('#scoring-page .jury-tabs-bar');
    const notation2TabBtn = document.querySelector('.jury-tab-notation2');
    const notation2Panel = document.getElementById('jury-tab-notation2');
    const notation3TabBtn = document.querySelector('.jury-tab-notation3');
    const notation3Panel = document.getElementById('jury-tab-notation3');
    const notation4TabBtn = document.querySelector('.jury-tab-notation4');
    const notation4Panel = document.getElementById('jury-tab-notation4');
    const duelsTabBtn = document.querySelector('.jury-tab-btn[data-jury-tab="duels"]');
    const duelsPanel = document.getElementById('jury-tab-duels');
    const monClassementTabBtn = document.querySelector('.jury-tab-btn[data-jury-tab="mon-classement"]');
    const monClassementPanel = document.getElementById('jury-tab-mon-classement');
    if (activeRoundType === 'Petite finale') {
        if (notation2TabBtn) notation2TabBtn.style.display = '';
        if (notation2Panel) notation2Panel.style.display = '';
        if (notation3TabBtn) notation3TabBtn.style.display = '';
        if (notation3Panel) notation3Panel.style.display = '';
        if (notation4TabBtn) notation4TabBtn.style.display = '';
        if (notation4Panel) notation4Panel.style.display = '';
        if (duelsTabBtn) duelsTabBtn.style.display = 'none';
        if (duelsPanel) duelsPanel.style.display = 'none';
        if (tabsBar) tabsBar.style.display = '';
        if (monClassementTabBtn) monClassementTabBtn.style.display = '';
        if (monClassementPanel) monClassementPanel.style.display = '';
    } else if (isIndividualNotationRound()) {
        if (notation2TabBtn) notation2TabBtn.style.display = 'none';
        if (notation2Panel) notation2Panel.style.display = 'none';
        if (notation3TabBtn) notation3TabBtn.style.display = 'none';
        if (notation3Panel) notation3Panel.style.display = 'none';
        if (notation4TabBtn) notation4TabBtn.style.display = 'none';
        if (notation4Panel) notation4Panel.style.display = 'none';
        if (duelsTabBtn) duelsTabBtn.style.display = 'none';
        if (duelsPanel) duelsPanel.style.display = 'none';
        if (monClassementTabBtn) monClassementTabBtn.style.display = 'none';
        if (monClassementPanel) monClassementPanel.style.display = 'none';
        if (tabsBar) tabsBar.style.display = 'none';
    } else {
        if (notation2TabBtn) notation2TabBtn.style.display = 'none';
        if (notation2Panel) notation2Panel.style.display = 'none';
        if (notation3TabBtn) notation3TabBtn.style.display = 'none';
        if (notation3Panel) notation3Panel.style.display = 'none';
        if (notation4TabBtn) notation4TabBtn.style.display = 'none';
        if (notation4Panel) notation4Panel.style.display = 'none';
        if (duelsTabBtn) duelsTabBtn.style.display = '';
        if (duelsPanel) duelsPanel.style.display = '';
        if (monClassementTabBtn) monClassementTabBtn.style.display = '';
        if (monClassementPanel) monClassementPanel.style.display = '';
        if (tabsBar) tabsBar.style.display = '';
    }
    
    // Mettre à jour les informations affichées
    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) {
        roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    }
    
    initTheme();
    createGridsNotationTwo();
    if (isSingleCandidateNotation()) {
        const intro1 = document.querySelector('#jury-tab-notation .jury-notation-intro');
        if (intro1) {
            intro1.textContent = activeRoundType === 'Petite finale'
                ? 'Noter un candidat à la fois : note de fond.'
                : 'Noter un candidat à la fois : Fond et Forme.';
        }
        const card2 = document.getElementById('jury-notation-card-2');
        const card1 = document.getElementById('jury-notation-card-1');
        const cols = document.getElementById('jury-notation-cols-main');
        if (card2) card2.style.display = 'none';
        if (card1) {
            card1.style.width = '100%';
            card1.style.maxWidth = '100%';
            card1.style.flex = '1 1 100%';
        }
        if (cols) cols.style.gridTemplateColumns = '1fr';
        const validateBtnMain = document.getElementById('validate-button');
        if (validateBtnMain) validateBtnMain.textContent = 'Valider la notation';
        if (activeRoundType === 'Petite finale') {
            document.querySelectorAll('#jury-tab-notation .control-group label').forEach(lab => { if (lab.textContent.includes('Fond')) lab.textContent = 'Fond'; });
        }
    }
    updateNotationTwoSelects();
    if (activeRoundType === 'Petite finale') {
        createGridsNotationTwoExo2();
        updateNotationTwoSelectsExo2();
        const sel1b = document.getElementById('candidate-select-1b');
        if (sel1b) sel1b.addEventListener('change', function() { loadCandidateNotationSideExo2(1, this.value || null); });
        const validateBtn2 = document.getElementById('validate-button-2');
        if (validateBtn2) validateBtn2.addEventListener('click', validateNotationTwoExo2);
        createGridsNotationExo3();
        const critereAssigneEl = document.getElementById('jury-critere-assigne');
        if (critereAssigneEl) {
            critereAssigneEl.textContent = currentJuryCriterePetiteFinale ? 'Critère à évaluer : ' + currentJuryCriterePetiteFinale : '';
            critereAssigneEl.style.display = currentJuryCriterePetiteFinale ? '' : 'none';
        }
        updateNotationSelectsExo3();
        const sel1c = document.getElementById('candidate-select-1c');
        if (sel1c) sel1c.addEventListener('change', function() { loadCandidateNotationSideExo3(1, this.value || null); });
        const validateBtn3 = document.getElementById('validate-button-3');
        if (validateBtn3) validateBtn3.addEventListener('click', validateNotationExo3);
        createGridsNotationExo4();
        updateNotationSelectsExo4();
        const sel1d = document.getElementById('candidate-select-1d');
        if (sel1d) sel1d.addEventListener('change', function() { loadCandidateNotationSideExo4(1, this.value || null); });
        const validateBtn4 = document.getElementById('validate-button-4');
        if (validateBtn4) validateBtn4.addEventListener('click', validateNotationExo4);
    }

    async function loadCandidateNotationSide(candNum, candidateId) {
        const c = CANDIDATES.find(x => x.id === candidateId);
        if (!c) return;
        const lockSnap = await getDoc(doc(db, "config", "locks"));
        const locks = lockSnap.exists() ? lockSnap.data().locks || {} : {};
        const isLocked = locks[candidateId]?.[currentJuryName] || false;
        if (isLocked) {
            await customAlert(`❌ Ce candidat est verrouillé.`);
            if (candNum === 1) { selectedCandidateId = null; document.getElementById('candidate-select-1').value = ''; document.getElementById('selected-candidate-display-1').textContent = 'Aucun'; }
            else { selectedCandidate2Id = null; document.getElementById('candidate-select-2').value = ''; document.getElementById('selected-candidate-display-2').textContent = 'Aucun'; }
            updateNotationTwoSelects();
            checkValidationNotationTwo();
            return;
        }
        const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
        const snap = await getDocs(q);
        const scores = snap.docs[0]?.data();
        const bothSet = scores && scores.score1 !== '-' && scores.score2 !== '-';
        if (candNum === 1) {
            selectedCandidateId = candidateId;
            document.getElementById('selected-candidate-display-1').textContent = bothSet ? c.name + ' (déjà noté)' : 'Candidat : ' + c.name;
            if (bothSet) {
                selectedScore1 = scores.score1; selectedScore2 = scores.score2;
                document.querySelectorAll('#grid-fond-1 .score-btn').forEach(b => { b.classList.remove('selected'); if (b.textContent === String(scores.score1) || (scores.score1 === 'EL' && b.textContent === 'Éliminé')) b.classList.add('selected'); });
                document.querySelectorAll('#grid-forme-1 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = scores.score1 === 'EL'; if (b.textContent === String(scores.score2)) b.classList.add('selected'); });
                document.getElementById('display-score-1-fond').textContent = scores.score1 === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + scores.score1;
                document.getElementById('display-score-1-forme').textContent = scores.score2 === 'EL' ? 'Note Forme : 0 (Éliminé)' : 'Note Forme : ' + scores.score2;
                if (scores.score1 === 'EL') document.getElementById('grid-forme-1').style.opacity = '0.5';
            } else {
                selectedScore1 = null; selectedScore2 = null;
                // Réinitialiser l'UI boutons (tours classiques)
                document.querySelectorAll('#grid-fond-1 .score-btn, #grid-forme-1 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-1').style.opacity = '1'; document.getElementById('grid-forme-1').style.pointerEvents = 'auto';
                document.getElementById('display-score-1-fond').textContent = 'Note Fond : -';
                document.getElementById('display-score-1-forme').textContent = 'Note Forme : -';
            }
            // Petite finale : synchroniser les curseurs 0–20 si présents
            if (activeRoundType === 'Petite finale') {
                const fondSlider = document.getElementById('pf-slider-fond-1');
                const fondNum = document.getElementById('pf-num-fond-1');
                const formeSlider = document.getElementById('pf-slider-forme-1');
                const formeNum = document.getElementById('pf-num-forme-1');
                const s1Val = scores && scores.score1 !== '-' ? parseInt(scores.score1, 10) : null;
                const s2Val = scores && scores.score2 !== '-' ? parseInt(scores.score2, 10) : null;
                if (fondSlider && fondNum && s1Val != null && !isNaN(s1Val)) {
                    fondSlider.value = s1Val;
                    fondNum.value = s1Val;
                    document.getElementById('display-score-1-fond').textContent = 'Note Fond : ' + s1Val;
                    selectedScore1 = String(s1Val);
                    selectedScore2 = '0';
                }
                if (formeSlider && formeNum && s2Val != null && !isNaN(s2Val)) {
                    formeSlider.value = s2Val;
                    formeNum.value = s2Val;
                    document.getElementById('display-score-1-forme').textContent = 'Note Forme : ' + s2Val;
                    selectedScore2 = String(s2Val);
                }
            }
        } else {
            selectedCandidate2Id = candidateId;
            document.getElementById('selected-candidate-display-2').textContent = bothSet ? c.name + ' (déjà noté)' : 'Candidat : ' + c.name;
            if (bothSet) {
                selectedScore1_c2 = scores.score1; selectedScore2_c2 = scores.score2;
                document.querySelectorAll('#grid-fond-2 .score-btn').forEach(b => { b.classList.remove('selected'); if (b.textContent === String(scores.score1) || (scores.score1 === 'EL' && b.textContent === 'Éliminé')) b.classList.add('selected'); });
                document.querySelectorAll('#grid-forme-2 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = scores.score1 === 'EL'; if (b.textContent === String(scores.score2)) b.classList.add('selected'); });
                document.getElementById('display-score-2-fond').textContent = scores.score1 === 'EL' ? 'Note Fond : Éliminé' : 'Note Fond : ' + scores.score1;
                document.getElementById('display-score-2-forme').textContent = scores.score2 === 'EL' ? 'Note Forme : 0 (Éliminé)' : 'Note Forme : ' + scores.score2;
                if (scores.score1 === 'EL') document.getElementById('grid-forme-2').style.opacity = '0.5';
            } else {
                selectedScore1_c2 = null; selectedScore2_c2 = null;
                document.querySelectorAll('#grid-fond-2 .score-btn, #grid-forme-2 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = false; b.style.opacity = '1'; });
                document.getElementById('grid-forme-2').style.opacity = '1'; document.getElementById('grid-forme-2').style.pointerEvents = 'auto';
                document.getElementById('display-score-2-fond').textContent = 'Note Fond : -';
                document.getElementById('display-score-2-forme').textContent = 'Note Forme : -';
            }
            if (activeRoundType === 'Petite finale') {
                const fondSlider = document.getElementById('pf-slider-fond-2');
                const fondNum = document.getElementById('pf-num-fond-2');
                const formeSlider = document.getElementById('pf-slider-forme-2');
                const formeNum = document.getElementById('pf-num-forme-2');
                const s1Val = scores && scores.score1 !== '-' ? parseInt(scores.score1, 10) : null;
                const s2Val = scores && scores.score2 !== '-' ? parseInt(scores.score2, 10) : null;
                if (fondSlider && fondNum && s1Val != null && !isNaN(s1Val)) {
                    fondSlider.value = s1Val;
                    fondNum.value = s1Val;
                    document.getElementById('display-score-2-fond').textContent = 'Note Fond : ' + s1Val;
                    selectedScore1_c2 = String(s1Val);
                    selectedScore2_c2 = '0';
                }
                if (formeSlider && formeNum && s2Val != null && !isNaN(s2Val)) {
                    formeSlider.value = s2Val;
                    formeNum.value = s2Val;
                    document.getElementById('display-score-2-forme').textContent = 'Note Forme : ' + s2Val;
                    selectedScore2_c2 = String(s2Val);
                }
            }
        }
        updateNotationTwoSelects();
        checkValidationNotationTwo();
    }

    document.getElementById('candidate-select-1').onchange = async function() {
        const candidateId = this.value;
        if (!candidateId) { selectedCandidateId = null; document.getElementById('selected-candidate-display-1').textContent = 'Aucun'; checkValidationNotationTwo(); updateNotationTwoSelects(); return; }
        await loadCandidateNotationSide(1, candidateId);
    };
    const candidateSelect2 = document.getElementById('candidate-select-2');
    if (candidateSelect2) {
        candidateSelect2.onchange = async function() {
            const candidateId = this.value;
            if (!candidateId) { selectedCandidate2Id = null; document.getElementById('selected-candidate-display-2').textContent = 'Aucun'; checkValidationNotationTwo(); updateNotationTwoSelects(); return; }
            await loadCandidateNotationSide(2, candidateId);
        };
    }

    document.getElementById('validate-button').onclick = async () => {
        const lockSnap = await getDoc(doc(db, "config", "locks"));
        const locks = lockSnap.exists() ? lockSnap.data().locks || {} : {};
        if (locks[selectedCandidateId]?.[currentJuryName] || (selectedCandidate2Id && locks[selectedCandidate2Id]?.[currentJuryName])) {
            await customAlert(`❌ Un candidat est verrouillé.`);
            return;
        }
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
        const roundId = activeRoundId || 'round1';

        async function saveOneScore(candidateId, score1, score2) {
            const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
            const existing = await getDocs(q);
            const data = { juryId: currentJuryName, juryName, candidateId, roundId, score1, score2, timestamp: new Date() };
            if (!existing.empty) {
                if (existing.docs.length > 1) { for (let i = 1; i < existing.docs.length; i++) await deleteDoc(doc(db, "scores", existing.docs[i].id)); }
                await setDoc(doc(db, "scores", existing.docs[0].id), data);
            } else {
                await addDoc(collection(db, "scores"), data);
            }
        }

        const s2a = activeRoundType === 'Petite finale' ? (selectedScore2 || '0') : selectedScore2;
        const s2b = activeRoundType === 'Petite finale' ? (selectedScore2_c2 || '0') : selectedScore2_c2;
        const savedCandidateId1 = selectedCandidateId;
        const savedCandidateId2 = selectedCandidate2Id;
        await saveOneScore(selectedCandidateId, selectedScore1, s2a);
        if (!isSingleCandidateNotation()) {
            await saveOneScore(selectedCandidate2Id, selectedScore1_c2, s2b);
        }

        selectedCandidateId = null; selectedScore1 = null; selectedScore2 = null;
        selectedCandidate2Id = null; selectedScore1_c2 = null; selectedScore2_c2 = null;
        document.getElementById('candidate-select-1').value = '';
        const sel2 = document.getElementById('candidate-select-2');
        if (sel2) sel2.value = '';
        document.getElementById('selected-candidate-display-1').textContent = 'Aucun';
        const selectedDisplay2 = document.getElementById('selected-candidate-display-2');
        if (selectedDisplay2) selectedDisplay2.textContent = 'Aucun';
        document.querySelectorAll('#grid-fond-1 .score-btn, #grid-forme-1 .score-btn, #grid-fond-2 .score-btn, #grid-forme-2 .score-btn').forEach(b => { b.classList.remove('selected'); b.disabled = false; b.style.opacity = '1'; });
        document.getElementById('grid-forme-1').style.opacity = '1'; document.getElementById('grid-forme-1').style.pointerEvents = 'auto';
        document.getElementById('grid-forme-2').style.opacity = '1'; document.getElementById('grid-forme-2').style.pointerEvents = 'auto';
        // Petite finale : reset curseurs épreuve 1
        const pf1Ids = [
            ['pf-slider-fond-1', 'pf-num-fond-1'],
            ['pf-slider-forme-1', 'pf-num-forme-1'],
            ['pf-slider-fond-2', 'pf-num-fond-2'],
            ['pf-slider-forme-2', 'pf-num-forme-2']
        ];
        pf1Ids.forEach(([sid, nid]) => {
            const s = document.getElementById(sid);
            const n = document.getElementById(nid);
            if (s) s.value = 0;
            if (n) n.value = '';
        });
        document.getElementById('display-score-1-fond').textContent = 'Note Fond : -'; document.getElementById('display-score-1-forme').textContent = 'Note Forme : -';
        const display2Fond = document.getElementById('display-score-2-fond');
        const display2Forme = document.getElementById('display-score-2-forme');
        if (display2Fond) display2Fond.textContent = 'Note Fond : -';
        if (display2Forme) display2Forme.textContent = 'Note Forme : -';
        updateNotationTwoSelects();
        checkValidationNotationTwo();
        setTimeout(async () => {
            if (savedCandidateId1) await checkAndQualifyCandidateFromJury(savedCandidateId1);
            if (savedCandidateId2) await checkAndQualifyCandidateFromJury(savedCandidateId2);
        }, 500);
        await customAlert(isSingleCandidateNotation()
            ? "✓ La notation a été enregistrée."
            : "✓ Les deux notations ont été enregistrées.");
    };
}

async function updateNotationTwoSelects() {
    const filtered = CANDIDATES.filter(c => c.tour === (activeRoundId || 'round1'));
    const sorted = [...filtered].sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
    const opts = (excludeId) => sorted.filter(c => c.id !== excludeId).map(c => ({ value: c.id, text: c.id + ' - ' + (c.name || c.id) }));
    const sel1 = document.getElementById('candidate-select-1');
    const sel2 = document.getElementById('candidate-select-2');
    if (!sel1) return;
    const useSecond = !!(sel2 && !isSingleCandidateNotation());
    const cur1 = sel1.value;
    const cur2 = useSecond ? sel2.value : '';
    const optionsFor1 = useSecond ? opts(cur2) : sorted.map(c => ({ value: c.id, text: c.id + ' - ' + (c.name || c.id) }));
    sel1.innerHTML = '<option value="">-- Choisir --</option>' + optionsFor1.map(o => `<option value="${o.value}">${o.text}</option>`).join('');
    if (useSecond) sel2.innerHTML = '<option value="">-- Choisir --</option>' + opts(cur1).map(o => `<option value="${o.value}">${o.text}</option>`).join('');
    if (cur1) sel1.value = cur1;
    if (useSecond && cur2) sel2.value = cur2;
    if (document.getElementById('candidate-select-1b')) updateNotationTwoSelectsExo2();
}

function checkValidationNotationTwo() {
    const btn = document.getElementById('validate-button');
    if (!btn) return;
    const ok = isSingleCandidateNotation()
        ? (selectedCandidateId && selectedScore1 != null && selectedScore2 != null)
        : (selectedCandidateId && selectedScore1 != null && selectedScore2 != null &&
           selectedCandidate2Id && selectedScore1_c2 != null && selectedScore2_c2 != null &&
           selectedCandidateId !== selectedCandidate2Id);
    btn.disabled = !ok;
}

function updateNotationTwoSelectsExo2() {
    const filtered = CANDIDATES.filter(c => c.tour === (activeRoundId || 'round1'));
    const sorted = [...filtered].sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
    const opts = (excludeId) => sorted.filter(c => c.id !== excludeId).map(c => ({ value: c.id, text: c.id + ' - ' + (c.name || c.id) }));
    const sel1 = document.getElementById('candidate-select-1b');
    if (!sel1) return;
    const cur1 = sel1.value;
    // Œuvre contemporaine : 1 seul candidat (pas de sel2b)
    const sel2 = document.getElementById('candidate-select-2b');
    const optionsFor1 = sel2 ? opts(sel2.value) : sorted.map(c => ({ value: c.id, text: c.id + ' - ' + (c.name || c.id) }));
    sel1.innerHTML = '<option value="">-- Choisir --</option>' + optionsFor1.map(o => `<option value="${o.value}">${o.text}</option>`).join('');
    if (cur1) sel1.value = cur1;
    if (sel2) {
        const cur2 = sel2.value;
        sel2.innerHTML = '<option value="">-- Choisir --</option>' + opts(cur1).map(o => `<option value="${o.value}">${o.text}</option>`).join('');
        if (cur2) sel2.value = cur2;
    }
}

function checkValidationNotationTwoExo2() {
    const btn = document.getElementById('validate-button-2');
    if (!btn) return;
    const ok = selectedCandidateIdExo2 && selectedScore1Exo2 != null;
    btn.disabled = !ok;
}

async function loadCandidateNotationSideExo2(candNum, candidateId) {
    if (!candidateId) {
        selectedCandidateIdExo2 = null;
        document.getElementById('selected-candidate-display-1b').textContent = 'Aucun';
        selectedScore1Exo2 = null;
        ['pf2-slider-globale-1', 'pf2-num-globale-1'].forEach(id => { const el = document.getElementById(id); if (el) el.value = el.type === 'range' ? 0 : 0; });
        const d = document.getElementById('display-oeuvre2-globale'); if (d) d.textContent = 'Note globale : -';
        updateNotationTwoSelectsExo2();
        checkValidationNotationTwoExo2();
        return;
    }
    const c = CANDIDATES.find(x => x.id === candidateId);
    if (!c) return;
    const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
    const snap = await getDocs(q);
    const scores = snap.docs[0]?.data();
    const s3 = scores && (scores.score3 != null && scores.score3 !== '') ? scores.score3 : '-';
    const s4 = scores && (scores.score4 != null && scores.score4 !== '') ? scores.score4 : '-';
    const allSet = s3 !== '-';
    selectedCandidateIdExo2 = candidateId;
    document.getElementById('selected-candidate-display-1b').textContent = allSet ? c.name + ' (déjà noté)' : 'Candidat : ' + c.name;
    selectedScore1Exo2 = s3 !== '-' ? s3 : null;
    const setEl = (sid, nid, did, val) => {
        const v = val !== '-' ? parseInt(val, 10) : null;
        const s = document.getElementById(sid);
        const n = document.getElementById(nid);
        const d = document.getElementById(did);
        if (s && v != null && !isNaN(v)) s.value = v;
        if (n) n.value = v != null ? v : '';
        if (d) d.textContent = v != null ? v : 'Note globale : -';
    };
    setEl('pf2-slider-globale-1', 'pf2-num-globale-1', 'display-oeuvre2-globale', s3);
    updateNotationTwoSelectsExo2();
    checkValidationNotationTwoExo2();
}

async function validateNotationTwoExo2() {
    const roundId = activeRoundId || 'round1';
    async function mergeScoreExo2(candidateId, score3, score4, score5, score6) {
        const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
        const existing = await getDocs(q);
        if (!existing.empty) {
            await setDoc(doc(db, "scores", existing.docs[0].id), { score3, score4, score5, score6, timestamp: new Date() }, { merge: true });
        } else {
            const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
            const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
            await addDoc(collection(db, "scores"), { juryId: currentJuryName, juryName, candidateId, roundId, score1: '-', score2: '-', score3, score4, score5, score6, timestamp: new Date() });
        }
    }
    await mergeScoreExo2(selectedCandidateIdExo2, selectedScore1Exo2, '-', '-', '-');
    selectedCandidateIdExo2 = null; selectedScore1Exo2 = null;
    const sel1b = document.getElementById('candidate-select-1b');
    if (sel1b) sel1b.value = '';
    document.getElementById('selected-candidate-display-1b').textContent = 'Aucun';
    ['pf2-slider-globale-1', 'pf2-num-globale-1'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = el.type === 'range' ? 0 : 0;
    });
    document.getElementById('display-oeuvre2-globale').textContent = 'Note globale : -';
    updateNotationTwoSelectsExo2();
    checkValidationNotationTwoExo2();
    await customAlert("✓ La notation (œuvre contemporaine) a été enregistrée.");
}

/** Grilles Le temps des discours (Petite finale — 1 candidat, 4 notes) */
function createGridsNotationExo3() {
    const wrapper = document.getElementById('œuvre-notes-wrapper-3');
    if (!wrapper) return;
    wrapper.innerHTML = '';
    const bottom = document.createElement('div');
    bottom.className = 'œuvre-notes-bottom';
    bottom.innerHTML = `
        <div class="œuvre-note-cell">
            <label>Note de fond</label>
            <div class="duel-score-input-wrap">
                <div class="duel-slider-row">
                    <span class="duel-slider-endcap">0</span>
                    <input type="range" id="pf3-slider-fond-1" min="0" max="20" value="0" class="duel-range-input">
                    <span class="duel-slider-endcap">20</span>
                    <input type="number" id="pf3-num-fond-1" min="0" max="20" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
                </div>
            </div>
            <p id="display-oeuvre3-fond" class="selection-info">-</p>
        </div>
        <div class="œuvre-note-cell">
            <label id="label-critere-exo3">${currentJuryCriterePetiteFinale ? `Note critère spécifique (${currentJuryCriterePetiteFinale})` : 'Note critère spécifique'}</label>
            <div class="duel-score-input-wrap">
                <div class="duel-slider-row">
                    <span class="duel-slider-endcap">0</span>
                    <input type="range" id="pf3-slider-critere-1" min="0" max="20" value="0" class="duel-range-input">
                    <span class="duel-slider-endcap">20</span>
                    <input type="number" id="pf3-num-critere-1" min="0" max="20" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
                </div>
            </div>
            <p id="display-oeuvre3-critere" class="selection-info">-</p>
        </div>
    `;
    wrapper.appendChild(bottom);
    const top = document.createElement('div');
    top.className = 'œuvre-notes-top';
    top.innerHTML = `
        <label>Note globale du discours</label>
        <div class="duel-score-input-wrap">
            <div class="duel-slider-row">
                <span class="duel-slider-endcap">0</span>
                <input type="range" id="pf3-slider-globale-1" min="0" max="30" value="0" class="duel-range-input">
                <span class="duel-slider-endcap">30</span>
                <input type="number" id="pf3-num-globale-1" min="0" max="30" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
            </div>
        </div>
        <p id="display-oeuvre3-globale" class="selection-info">Note globale : -</p>
    `;
    wrapper.appendChild(top);
    const bindOeuvre3 = (sliderId, numId, displayId, maxVal, setScore) => {
        const s = document.getElementById(sliderId);
        const n = document.getElementById(numId);
        const d = document.getElementById(displayId);
        const setValue = (v) => {
            const num = Math.min(maxVal, Math.max(0, parseInt(String(v), 10)));
            if (isNaN(num)) return;
            setScore(String(num));
            if (n) n.value = num;
            if (s) s.value = num;
            if (d) d.textContent = num;
            checkValidationNotationExo3();
        };
        if (n) { n.addEventListener('input', () => setValue(n.value)); n.addEventListener('change', () => setValue(n.value)); }
        if (s) s.addEventListener('input', () => setValue(s.value));
    };
    bindOeuvre3('pf3-slider-globale-1', 'pf3-num-globale-1', 'display-oeuvre3-globale', 30, v => { selectedScore1Exo3 = v; });
    bindOeuvre3('pf3-slider-fond-1', 'pf3-num-fond-1', 'display-oeuvre3-fond', 20, v => { selectedScore2Exo3 = v; });
    bindOeuvre3('pf3-slider-critere-1', 'pf3-num-critere-1', 'display-oeuvre3-critere', 20, v => { selectedScore3Exo3 = v; });
}

function updateNotationSelectsExo3() {
    const filtered = CANDIDATES.filter(c => c.tour === (activeRoundId || 'round1'));
    const sorted = [...filtered].sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
    const sel1 = document.getElementById('candidate-select-1c');
    if (!sel1) return;
    const cur1 = sel1.value;
    sel1.innerHTML = '<option value="">-- Choisir --</option>' + sorted.map(c => ({ value: c.id, text: c.id + ' - ' + (c.name || c.id) })).map(o => `<option value="${o.value}">${o.text}</option>`).join('');
    if (cur1) sel1.value = cur1;
}

function checkValidationNotationExo3() {
    const btn = document.getElementById('validate-button-3');
    if (!btn) return;
    btn.disabled = !(selectedCandidateIdExo3 && selectedScore1Exo3 != null && selectedScore2Exo3 != null && selectedScore3Exo3 != null);
}

async function loadCandidateNotationSideExo3(candNum, candidateId) {
    if (!candidateId) {
        selectedCandidateIdExo3 = null;
        document.getElementById('selected-candidate-display-1c').textContent = 'Aucun';
        selectedScore1Exo3 = null; selectedScore2Exo3 = null; selectedScore3Exo3 = null;
        ['pf3-slider-globale-1', 'pf3-num-globale-1', 'pf3-slider-fond-1', 'pf3-num-fond-1', 'pf3-slider-critere-1', 'pf3-num-critere-1'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = el.type === 'range' ? 0 : 0;
        });
        document.getElementById('display-oeuvre3-globale').textContent = 'Note globale : -';
        ['display-oeuvre3-fond', 'display-oeuvre3-critere'].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = '-'; });
        updateNotationSelectsExo3();
        checkValidationNotationExo3();
        return;
    }
    const cand = CANDIDATES.find(x => x.id === candidateId);
    if (!cand) return;
    const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
    const snap = await getDocs(q);
    const data = snap.docs[0]?.data();
    const s7 = data && (data.score7 != null && data.score7 !== '') ? data.score7 : '-';
    const s8 = data && (data.score8 != null && data.score8 !== '') ? data.score8 : '-';
    const s9 = data && (data.score9 != null && data.score9 !== '') ? data.score9 : '-';
    const allSet = s7 !== '-' && s8 !== '-' && s9 !== '-';
    selectedCandidateIdExo3 = candidateId;
    document.getElementById('selected-candidate-display-1c').textContent = allSet ? cand.name + ' (déjà noté)' : 'Candidat : ' + cand.name;
    selectedScore1Exo3 = s7 !== '-' ? s7 : null;
    selectedScore2Exo3 = s8 !== '-' ? s8 : null;
    selectedScore3Exo3 = s9 !== '-' ? s9 : null;
    const setEl = (sid, nid, did, val) => {
        const v = val !== '-' ? parseInt(val, 10) : null;
        const s = document.getElementById(sid);
        const n = document.getElementById(nid);
        const d = document.getElementById(did);
        if (s && v != null && !isNaN(v)) s.value = v;
        if (n) n.value = v != null ? v : '';
        if (d) d.textContent = v != null ? v : (did === 'display-oeuvre3-globale' ? 'Note globale : -' : '-');
    };
    setEl('pf3-slider-globale-1', 'pf3-num-globale-1', 'display-oeuvre3-globale', s7);
    setEl('pf3-slider-fond-1', 'pf3-num-fond-1', 'display-oeuvre3-fond', s8);
    setEl('pf3-slider-critere-1', 'pf3-num-critere-1', 'display-oeuvre3-critere', s9);
    updateNotationSelectsExo3();
    checkValidationNotationExo3();
}

async function validateNotationExo3() {
    const roundId = activeRoundId || 'round1';
    const q = query(collection(db, "scores"), where("candidateId", "==", selectedCandidateIdExo3), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
    const existing = await getDocs(q);
    const payload = { score7: selectedScore1Exo3, score8: selectedScore2Exo3, score9: selectedScore3Exo3, timestamp: new Date() };
    if (!existing.empty) {
        await setDoc(doc(db, "scores", existing.docs[0].id), payload, { merge: true });
    } else {
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
        await addDoc(collection(db, "scores"), { juryId: currentJuryName, juryName, candidateId: selectedCandidateIdExo3, roundId, score1: '-', score2: '-', score3: '-', score4: '-', score5: '-', score6: '-', score7: selectedScore1Exo3, score8: selectedScore2Exo3, score9: selectedScore3Exo3, score10: '-', timestamp: new Date() });
    }
    selectedCandidateIdExo3 = null; selectedScore1Exo3 = null; selectedScore2Exo3 = null; selectedScore3Exo3 = null;
    const sel1c = document.getElementById('candidate-select-1c');
    if (sel1c) sel1c.value = '';
    document.getElementById('selected-candidate-display-1c').textContent = 'Aucun';
    ['pf3-slider-globale-1', 'pf3-num-globale-1', 'pf3-slider-fond-1', 'pf3-num-fond-1', 'pf3-slider-critere-1', 'pf3-num-critere-1'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = el.type === 'range' ? 0 : 0;
    });
    document.getElementById('display-oeuvre3-globale').textContent = 'Note globale : -';
    ['display-oeuvre3-fond', 'display-oeuvre3-critere'].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = '-'; });
    updateNotationSelectsExo3();
    checkValidationNotationExo3();
    await customAlert("✓ La notation (Le temps des discours) a été enregistrée.");
}

/** Grille Artefact (Petite finale — 1 candidat, 1 note de fond /15) */
function createGridsNotationExo4() {
    const wrapper = document.getElementById('œuvre-notes-wrapper-4');
    if (!wrapper) return;
    wrapper.innerHTML = `
        <div class="œuvre-notes-top">
            <label>Note de fond</label>
            <div class="duel-score-input-wrap">
                <div class="duel-slider-row">
                    <span class="duel-slider-endcap">0</span>
                    <input type="range" id="pf4-slider-fond-1" min="0" max="15" value="0" class="duel-range-input">
                    <span class="duel-slider-endcap">15</span>
                    <input type="number" id="pf4-num-fond-1" min="0" max="15" step="1" value="" placeholder="0" class="duel-num-input" inputmode="numeric">
                </div>
            </div>
            <p id="display-oeuvre4-fond" class="selection-info">Note fond : -</p>
        </div>
    `;
    const slider = document.getElementById('pf4-slider-fond-1');
    const num = document.getElementById('pf4-num-fond-1');
    const display = document.getElementById('display-oeuvre4-fond');
    const setValue = (v) => {
        const parsed = Math.min(15, Math.max(0, parseInt(String(v), 10)));
        if (isNaN(parsed)) return;
        selectedScore1Exo4 = String(parsed);
        if (slider) slider.value = parsed;
        if (num) num.value = parsed;
        if (display) display.textContent = parsed;
        checkValidationNotationExo4();
    };
    if (slider) slider.addEventListener('input', () => setValue(slider.value));
    if (num) {
        num.addEventListener('input', () => setValue(num.value));
        num.addEventListener('change', () => setValue(num.value));
    }
}

function updateNotationSelectsExo4() {
    const filtered = CANDIDATES.filter(c => c.tour === (activeRoundId || 'round1'));
    const sorted = [...filtered].sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
    const sel = document.getElementById('candidate-select-1d');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = '<option value="">-- Choisir --</option>' + sorted
        .map(c => `<option value="${c.id}">${c.id} - ${c.name || c.id}</option>`)
        .join('');
    if (current) sel.value = current;
}

function checkValidationNotationExo4() {
    const btn = document.getElementById('validate-button-4');
    if (!btn) return;
    btn.disabled = !(selectedCandidateIdExo4 && selectedScore1Exo4 != null);
}

async function loadCandidateNotationSideExo4(candNum, candidateId) {
    if (!candidateId) {
        selectedCandidateIdExo4 = null;
        selectedScore1Exo4 = null;
        const nameEl = document.getElementById('selected-candidate-display-1d');
        if (nameEl) nameEl.textContent = 'Aucun';
        const slider = document.getElementById('pf4-slider-fond-1');
        const num = document.getElementById('pf4-num-fond-1');
        const display = document.getElementById('display-oeuvre4-fond');
        if (slider) slider.value = 0;
        if (num) num.value = '';
        if (display) display.textContent = 'Note fond : -';
        updateNotationSelectsExo4();
        checkValidationNotationExo4();
        return;
    }
    const cand = CANDIDATES.find(x => x.id === candidateId);
    if (!cand) return;
    const q = query(collection(db, "scores"), where("candidateId", "==", candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId || 'round1'));
    const snap = await getDocs(q);
    const data = snap.docs[0]?.data();
    const s10 = data && (data.score10 != null && data.score10 !== '') ? data.score10 : '-';
    selectedCandidateIdExo4 = candidateId;
    selectedScore1Exo4 = s10 !== '-' ? s10 : null;
    const nameEl = document.getElementById('selected-candidate-display-1d');
    if (nameEl) nameEl.textContent = s10 !== '-' ? (cand.name + ' (déjà noté)') : ('Candidat : ' + cand.name);
    const slider = document.getElementById('pf4-slider-fond-1');
    const num = document.getElementById('pf4-num-fond-1');
    const display = document.getElementById('display-oeuvre4-fond');
    const value = s10 !== '-' ? parseInt(s10, 10) : null;
    if (slider) slider.value = value != null && !isNaN(value) ? value : 0;
    if (num) num.value = value != null && !isNaN(value) ? value : '';
    if (display) display.textContent = value != null && !isNaN(value) ? String(value) : 'Note fond : -';
    updateNotationSelectsExo4();
    checkValidationNotationExo4();
}

async function validateNotationExo4() {
    const roundId = activeRoundId || 'round1';
    const q = query(collection(db, "scores"), where("candidateId", "==", selectedCandidateIdExo4), where("juryId", "==", currentJuryName), where("roundId", "==", roundId));
    const existing = await getDocs(q);
    const payload = { score10: selectedScore1Exo4, timestamp: new Date() };
    if (!existing.empty) {
        await setDoc(doc(db, "scores", existing.docs[0].id), payload, { merge: true });
    } else {
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
        await addDoc(collection(db, "scores"), { juryId: currentJuryName, juryName, candidateId: selectedCandidateIdExo4, roundId, score1: '-', score2: '-', score3: '-', score4: '-', score5: '-', score6: '-', score7: '-', score8: '-', score9: '-', score10: selectedScore1Exo4, timestamp: new Date() });
    }
    selectedCandidateIdExo4 = null;
    selectedScore1Exo4 = null;
    const sel = document.getElementById('candidate-select-1d');
    if (sel) sel.value = '';
    const nameEl = document.getElementById('selected-candidate-display-1d');
    if (nameEl) nameEl.textContent = 'Aucun';
    const slider = document.getElementById('pf4-slider-fond-1');
    const num = document.getElementById('pf4-num-fond-1');
    const display = document.getElementById('display-oeuvre4-fond');
    if (slider) slider.value = 0;
    if (num) num.value = '';
    if (display) display.textContent = 'Note fond : -';
    updateNotationSelectsExo4();
    checkValidationNotationExo4();
    await customAlert("✓ La notation (Artefact) a été enregistrée.");
}

/** Gestion des onglets jury : Notation | Duels | Mon classement */
function setupJuryTabs() {
    const btns = document.querySelectorAll('.jury-tab-btn');
    const contents = document.querySelectorAll('.jury-tab-content');
    btns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-jury-tab');
            btns.forEach(b => { b.classList.remove('active'); });
            contents.forEach(c => { c.classList.remove('active'); });
            btn.classList.add('active');
            const panel = document.getElementById('jury-tab-' + tab);
            if (panel) panel.classList.add('active');
            document.querySelectorAll('.jury-notation-validate-wrap').forEach(w => {
                w.classList.toggle('is-active', w.getAttribute('data-validate-for') === tab);
            });
            const tabType = btn.getAttribute('data-tab-type');
            if (tab === 'duels' || tabType === 'duels') renderJuryDuelsPanel();
            if (tab === 'mon-classement' || tabType === 'classement') renderJuryMonClassementPanel();
        });
    });
}

function escapeDuelName(name) {
    return String(name == null ? '' : name).replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function getJuriesOnDuelRound(roundId) {
    return (JURIES || []).filter(j => Array.isArray(j.rounds) && j.rounds.includes(roundId));
}

/** Calcule le résultat majoritaire d'un duel à partir des votes des jurys du tour. */
function computeDuelMajority(duel, votesByJury, juriesOnRound) {
    const counts = {};
    counts[duel.candidate1Id] = 0;
    counts[duel.candidate2Id] = 0;
    let voteCount = 0;
    (juriesOnRound || []).forEach(j => {
        const pick = votesByJury && votesByJury[j.id] ? votesByJury[j.id][duel.duelId] : null;
        if (pick === duel.candidate1Id || pick === duel.candidate2Id) {
            counts[pick] += 1;
            voteCount += 1;
        }
    });
    const c1 = counts[duel.candidate1Id] || 0;
    const c2 = counts[duel.candidate2Id] || 0;
    if (voteCount === 0 || c1 === c2) {
        return { tied: true, winnerId: null, counts: { [duel.candidate1Id]: c1, [duel.candidate2Id]: c2 }, voteCount };
    }
    return {
        tied: false,
        winnerId: c1 > c2 ? duel.candidate1Id : duel.candidate2Id,
        counts: { [duel.candidate1Id]: c1, [duel.candidate2Id]: c2 },
        voteCount
    };
}

function juryHasCompleteDuelVotes(votesMap, duels) {
    const completeDuels = (duels || []).filter(d => d.candidate1Id && d.candidate2Id && d.duelId);
    if (completeDuels.length === 0) return false;
    return completeDuels.every(d => {
        const pick = votesMap && votesMap[d.duelId];
        return pick === d.candidate1Id || pick === d.candidate2Id;
    });
}

function allJuriesHaveCompleteDuelVotes(votesByJury, duels, juriesOnRound) {
    if (!juriesOnRound || juriesOnRound.length === 0) return false;
    return juriesOnRound.every(j => juryHasCompleteDuelVotes(votesByJury[j.id] || {}, duels));
}

function styleDuelChoiceButton(selected, otherSelected, tiedYellow, pending, minWidthCss) {
    const sizeLock = 'box-sizing: border-box;' + (minWidthCss ? (' min-width: ' + minWidthCss + ';') : '');
    if (tiedYellow) {
        return 'padding: 8px 14px; border-radius: 6px; border: 2px solid #e6b800; cursor: pointer; font-weight: 600; background: #ffeb3b; color: #222; font-size: 1em;' + sizeLock;
    }
    if (pending) {
        // 1er clic : ✓ à la place du nom — même taille de case
        return 'padding: 8px 14px; border-radius: 6px; border: 2px solid var(--border-color); cursor: pointer; font-weight: 600; background: var(--success-color); color: white; font-size: 1em;' + sizeLock;
    }
    if (selected) {
        return 'padding: 8px 14px; border-radius: 6px; border: 2px solid var(--border-color); cursor: pointer; font-weight: 600; background: var(--success-color); color: white; font-size: 1em;' + sizeLock;
    }
    if (otherSelected) {
        return 'padding: 8px 14px; border-radius: 6px; border: 2px solid var(--border-color); cursor: pointer; font-weight: 600; background: var(--danger-color); color: white; font-size: 1em;' + sizeLock;
    }
    return 'padding: 8px 14px; border-radius: 6px; border: 2px solid var(--border-color); cursor: pointer; font-weight: 600; background: var(--input-bg); color: var(--text-color); font-size: 1em;' + sizeLock;
}

/** Largeur min commune des 2 boutons d'un duel (évite le redimensionnement au ✓). */
function duelVotePairMinWidth(name1, name2) {
    const n = Math.max(String(name1 || '').length, String(name2 || '').length, 4);
    return (n + 2) + 'ch';
}

/** Pending picks for double-tap confirmation of own vote: { [duelId]: candidateId } */
let juryDuelsPendingPick = {};
let juryVoteOutsideCancelBound = false;

/** Tous les jurys du tour ont-ils voté pour CE duel ? */
function allJuriesVotedOnDuel(votesByJury, duel, juriesOnRound) {
    if (!duel || !duel.duelId || !duel.candidate1Id || !duel.candidate2Id) return false;
    if (!juriesOnRound || juriesOnRound.length === 0) return false;
    return juriesOnRound.every(j => {
        const pick = votesByJury && votesByJury[j.id] ? votesByJury[j.id][duel.duelId] : null;
        return pick === duel.candidate1Id || pick === duel.candidate2Id;
    });
}

function countJuriesVotedOnDuel(votesByJury, duel, juriesOnRound) {
    if (!duel || !duel.duelId) return 0;
    return (juriesOnRound || []).filter(j => {
        const pick = votesByJury && votesByJury[j.id] ? votesByJury[j.id][duel.duelId] : null;
        return pick === duel.candidate1Id || pick === duel.candidate2Id;
    }).length;
}

function clearAllJuryVotePendingAndRefresh() {
    const had = Object.keys(juryDuelsPendingPick).length > 0;
    juryDuelsPendingPick = {};
    if (had && typeof renderJuryDuelsPanel === 'function') renderJuryDuelsPanel();
}

function ensureJuryVoteOutsideClickCancel() {
    if (juryVoteOutsideCancelBound) return;
    juryVoteOutsideCancelBound = true;
    document.addEventListener('click', () => {
        if (Object.keys(juryDuelsPendingPick).length === 0) return;
        clearAllJuryVotePendingAndRefresh();
    });
}

function getDuelWinnerVideoUrl(duel) {
    if (!duel || !duel.winnerId) return '';
    if (duel.winnerId === duel.candidate1Id) return duel.candidate1VideoUrl || '';
    if (duel.winnerId === duel.candidate2Id) return duel.candidate2VideoUrl || '';
    return '';
}

function allCompleteDuelsHaveWinners(duels) {
    const complete = (duels || []).filter(d => d.candidate1Id && d.candidate2Id);
    return complete.length > 0 && complete.every(d => !!d.winnerId);
}

/** Envoie la référence vidéo (localvideo: / duelvideo: / https) — résolution côté classement (PC projecteur). */
async function triggerDuelWinnerAnimation(duel, roundId) {
    const videoRef = getDuelWinnerVideoUrl(duel);
    if (!duel || !videoRef) return false;
    try {
        await setDoc(doc(db, 'config', 'duelAnimation'), {
            token: Date.now(),
            active: true,
            videoUrl: videoRef,
            candidateId: duel.winnerId || null,
            duelId: duel.duelId || null,
            roundId: roundId || null,
            queue: [],
            updatedAt: new Date()
        });
        return true;
    } catch (e) {
        console.error(e);
        return false;
    }
}

async function triggerDuelWinnerAnimationQueue(duelsWithWinner, roundId) {
    const items = [];
    for (const d of (duelsWithWinner || [])) {
        const videoRef = getDuelWinnerVideoUrl(d);
        if (!videoRef) continue;
        items.push({
            videoUrl: videoRef,
            candidateId: d.winnerId || null,
            duelId: d.duelId || null,
            roundId: roundId || null
        });
    }
    if (items.length === 0) return false;
    try {
        await setDoc(doc(db, 'config', 'duelAnimation'), {
            token: Date.now(),
            active: true,
            videoUrl: items[0].videoUrl,
            candidateId: items[0].candidateId,
            duelId: items[0].duelId,
            roundId: roundId || null,
            queue: items.slice(1),
            updatedAt: new Date()
        });
        return true;
    } catch (e) {
        console.error(e);
        return false;
    }
}

async function maybeAutoPlayDuelAnimation(duel, roundId, autoPlayEnabled) {
    if (!autoPlayEnabled || !duel) return;
    if (!getDuelWinnerVideoUrl(duel)) return;
    await triggerDuelWinnerAnimation(duel, roundId);
}

/** Double-tap pour confirmer son propre vote (1er clic = ✓ vert + autre en rouge, 2e = envoi ; clic ailleurs = annule). */
function bindJuryVoteDoubleTap(btn, duelId, candidateId, candidateName, hintEl, onConfirm) {
    ensureJuryVoteOutsideClickCancel();
    btn.title = 'Touchez deux fois pour confirmer votre choix';
    btn.setAttribute('data-duel-vote-btn', '1');
    btn.setAttribute('data-duel-id', duelId);
    btn.setAttribute('data-candidate-id', candidateId);
    btn.setAttribute('data-candidate-name', candidateName || '');
    btn.onclick = (e) => {
        e.stopPropagation();
        const prev = juryDuelsPendingPick[duelId];
        // 2e clic sur le même choix → confirmation définitive
        if (prev === candidateId) {
            delete juryDuelsPendingPick[duelId];
            if (hintEl) hintEl.textContent = 'Envoi…';
            onConfirm();
            return;
        }
        // 1er clic : ✓ sur ce bouton (taille inchangée), l'autre passe au rouge (perdant)
        juryDuelsPendingPick[duelId] = candidateId;
        const wrap = btn.parentElement;
        const minW = (wrap && wrap.getAttribute('data-min-width')) || '';
        if (wrap) {
            wrap.querySelectorAll('button[data-duel-vote-btn]').forEach(b => {
                const name = b.getAttribute('data-candidate-name') || '';
                if (b === btn) {
                    b.textContent = '✓';
                    b.style.cssText = styleDuelChoiceButton(false, false, false, true, minW);
                } else {
                    b.textContent = name;
                    b.style.cssText = styleDuelChoiceButton(false, true, false, false, minW);
                }
            });
        }
        if (hintEl) {
            hintEl.innerHTML = '<span style="color:var(--success-color);font-weight:700;">✓ Validé — cliquez encore pour confirmer votre choix</span>';
        }
    };
}

/** Empêche les finalisations / animations en double si plusieurs listeners arrivent en même temps. */
let majorityFinalizeInFlight = false;

/**
 * Applique automatiquement le gagnant d'un duel dès que TOUS les jurys ont voté CE duel.
 * Les duels se finalisent donc un par un. Le président n'intervient qu'en cas d'égalité.
 */
async function maybeFinalizeMajorityResults(roundId) {
    if (!roundId || majorityFinalizeInFlight) return;
    majorityFinalizeInFlight = true;
    try {
        if (!JURIES || JURIES.length === 0) await loadJuriesConfig();
        const ref = doc(db, 'duel_results', roundId);
        const snap = await getDoc(ref);
        if (!snap.exists() || snap.data().majorityVoteEnabled !== true) return;
        const data = snap.data();
        const duels = Array.isArray(data.duels) ? data.duels.map(d => ({ ...d })) : [];
        const votesByJury = data.votes || {};
        const tieBreakers = data.tieBreakers || {};
        const juriesOnRound = getJuriesOnDuelRound(roundId);

        const newlyWon = [];
        let changed = false;
        for (const duel of duels) {
            if (!duel.candidate1Id || !duel.candidate2Id || duel.winnerId) continue;
            if (!allJuriesVotedOnDuel(votesByJury, duel, juriesOnRound)) continue;
            const majority = computeDuelMajority(duel, votesByJury, juriesOnRound);
            let winnerId = null;
            if (majority.tied) {
                const tb = tieBreakers[duel.duelId];
                if (tb === duel.candidate1Id || tb === duel.candidate2Id) winnerId = tb;
            } else {
                winnerId = majority.winnerId;
            }
            if (winnerId) {
                duel.winnerId = winnerId;
                newlyWon.push(duel);
                changed = true;
            }
        }
        if (!changed) return;

        const majorityValidated = allCompleteDuelsHaveWinners(duels);
        await setDoc(ref, {
            roundId,
            duels,
            majorityVoteEnabled: true,
            majorityValidated,
            updatedAt: new Date()
        }, { merge: true });

        if (data.autoPlayWinnerAnimation === true && newlyWon.length > 0) {
            await triggerDuelWinnerAnimationQueue(newlyWon, roundId);
        }
    } catch (e) {
        console.error(e);
    } finally {
        majorityFinalizeInFlight = false;
    }
}

/** Onglet Duels : gagnants (président seul, ou vote majoritaire si option admin activée). */
async function renderJuryDuelsPanel() {
    const messageEl = document.getElementById('jury-duels-message');
    const listEl = document.getElementById('jury-duels-list');
    if (!messageEl || !listEl) return;
    const roundId = activeRoundId || 'round1';
    if (CANDIDATES.length === 0) {
        const candSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (candSnap.exists()) CANDIDATES = candSnap.data().candidates || [];
    }
    try {
        const snap = await getDoc(doc(db, "duel_results", roundId));
        const data = snap.exists() ? (snap.data() || {}) : {};
        const duels = Array.isArray(data.duels) ? [...data.duels] : [];
        const majorityEnabled = data.majorityVoteEnabled === true;
        const autoPlayEnabled = data.autoPlayWinnerAnimation === true;
        if (majorityEnabled) {
            try { await loadJuriesConfig(); } catch (e) { console.error(e); }
        } else if (!JURIES || JURIES.length === 0) {
            try { await loadJuriesConfig(); } catch (e) { console.error(e); }
        }
        const votesByJury = (data.votes && typeof data.votes === 'object') ? data.votes : {};
        const tieBreakers = (data.tieBreakers && typeof data.tieBreakers === 'object') ? data.tieBreakers : {};
        const juriesOnRound = getJuriesOnDuelRound(roundId);
        const myVotes = votesByJury[currentJuryName] || {};
        const allValidated = allCompleteDuelsHaveWinners(duels);
        const needsPresidentTieBreak = majorityEnabled && isCurrentUserPresident && !allValidated
            && duels.some(d => {
                if (!d.candidate1Id || !d.candidate2Id || d.winnerId) return false;
                if (!allJuriesVotedOnDuel(votesByJury, d, juriesOnRound)) return false;
                const majority = computeDuelMajority(d, votesByJury, juriesOnRound);
                return majority.tied && !tieBreakers[d.duelId];
            });
        const validatedCount = duels.filter(d => d.candidate1Id && d.candidate2Id && d.winnerId).length;
        const duelTotal = duels.filter(d => d.candidate1Id && d.candidate2Id).length;
        const anyDuelReady = majorityEnabled && duels.some(d =>
            d.candidate1Id && d.candidate2Id && !d.winnerId && allJuriesVotedOnDuel(votesByJury, d, juriesOnRound)
        );

        // Finaliser chaque duel dès que tous les jurys ont voté CE duel
        if (majorityEnabled && !allValidated && anyDuelReady) {
            maybeFinalizeMajorityResults(roundId);
        }

        messageEl.style.display = duels.length === 0 ? 'block' : 'none';
        messageEl.textContent = duels.length === 0 ? 'Aucun duel pour ce tour.' : '';
        listEl.style.display = duels.length > 0 ? 'block' : 'none';
        listEl.innerHTML = '';

        if (duels.length > 0 && majorityEnabled && !allValidated) {
            const info = document.createElement('p');
            info.style.cssText = 'text-align:center;color:var(--text-secondary);margin:0 0 14px;';
            if (needsPresidentTieBreak) {
                info.textContent = 'Égalité(s) à départager : un seul clic du président suffit. Duels tranchés : ' + validatedCount + '/' + duelTotal + '.';
            } else if (isCurrentUserPresident) {
                info.textContent = '2 clics pour confirmer votre vote (✓ puis encore un clic). Un duel est tranché dès que tous les jurys l’ont voté. Vous n’intervenez qu’en cas d’égalité. (' + validatedCount + '/' + duelTotal + ')';
            } else {
                info.textContent = '2 clics pour confirmer votre choix (✓ puis encore un clic). Un duel est tranché dès que tous les jurys ont voté ce duel. (' + validatedCount + '/' + duelTotal + ')';
            }
            listEl.appendChild(info);
        }

        duels.forEach((duel, i) => {
            const c1 = CANDIDATES.find(c => c.id === duel.candidate1Id);
            const c2 = CANDIDATES.find(c => c.id === duel.candidate2Id);
            const name1 = (c1 ? c1.name : duel.candidate1Id) || duel.candidate1Id;
            const name2 = (c2 ? c2.name : duel.candidate2Id) || duel.candidate2Id;
            const card = document.createElement('div');
            card.style.cssText = 'display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 14px; margin-bottom: 10px; border: 2px solid var(--border-color); border-radius: 8px; background: var(--input-bg);';
            const titleSpan = document.createElement('span');
            titleSpan.style.cssText = 'font-weight: 600; color: var(--text-color);';
            titleSpan.textContent = 'Duel ' + (i + 1);
            card.appendChild(titleSpan);
            const pendingId = juryDuelsPendingPick[duel.duelId] || null;

            if (!majorityEnabled) {
                const is1Winner = duel.winnerId === duel.candidate1Id;
                const is2Winner = duel.winnerId === duel.candidate2Id;
                const color1 = duel.winnerId ? (is1Winner ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)';
                const color2 = duel.winnerId ? (is2Winner ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)';
                const vsSpan = document.createElement('span');
                vsSpan.innerHTML = '<span style="color: ' + color1 + '; font-weight: 600;">' + escapeDuelName(name1) + '</span> <strong>vs</strong> <span style="color: ' + color2 + '; font-weight: 600;">' + escapeDuelName(name2) + '</span>';
                const winnerSpan = document.createElement('span');
                winnerSpan.style.color = 'var(--text-color)';
                if (duel.winnerId) {
                    const winnerName = duel.winnerId === duel.candidate1Id ? name1 : name2;
                    winnerSpan.innerHTML = 'Gagnant : <span style="color: var(--success-color); font-weight: 600;">' + escapeDuelName(winnerName) + '</span>';
                } else {
                    winnerSpan.textContent = 'Gagnant : —';
                }
                card.appendChild(vsSpan);
                card.appendChild(winnerSpan);
                if (isCurrentUserPresident) {
                    const wrap = document.createElement('span');
                    wrap.style.display = 'flex'; wrap.style.gap = '10px'; wrap.style.alignItems = 'center';
                    const btn1 = document.createElement('button');
                    btn1.type = 'button';
                    btn1.textContent = name1;
                    btn1.style.cssText = styleDuelChoiceButton(is1Winner, !!duel.winnerId && !is1Winner, false, false);
                    btn1.onclick = () => jurySetDuelWinner(roundId, duels, i, duel.candidate1Id, autoPlayEnabled);
                    const btn2 = document.createElement('button');
                    btn2.type = 'button';
                    btn2.textContent = name2;
                    btn2.style.cssText = styleDuelChoiceButton(is2Winner, !!duel.winnerId && !is2Winner, false, false);
                    btn2.onclick = () => jurySetDuelWinner(roundId, duels, i, duel.candidate2Id, autoPlayEnabled);
                    wrap.appendChild(btn1); wrap.appendChild(btn2);
                    card.appendChild(wrap);
                }
                listEl.appendChild(card);
                return;
            }

            // Mode majorité — duel déjà validé
            if (duel.winnerId) {
                const is1Winner = duel.winnerId === duel.candidate1Id;
                const is2Winner = duel.winnerId === duel.candidate2Id;
                const color1 = is1Winner ? 'var(--success-color)' : 'var(--danger-color)';
                const color2 = is2Winner ? 'var(--success-color)' : 'var(--danger-color)';
                const vsSpan = document.createElement('span');
                vsSpan.innerHTML = '<span style="color: ' + color1 + '; font-weight: 600;">' + escapeDuelName(name1) + '</span> <strong>vs</strong> <span style="color: ' + color2 + '; font-weight: 600;">' + escapeDuelName(name2) + '</span>';
                const winnerSpan = document.createElement('span');
                const winnerName = is1Winner ? name1 : name2;
                winnerSpan.innerHTML = 'Gagnant : <span style="color: var(--success-color); font-weight: 600;">' + escapeDuelName(winnerName) + '</span>';
                card.appendChild(vsSpan);
                card.appendChild(winnerSpan);
                listEl.appendChild(card);
                return;
            }

            // Ce duel : tous les jurys ont voté → majorité / égalité (président départage en 1 clic)
            const duelFullyVoted = allJuriesVotedOnDuel(votesByJury, duel, juriesOnRound);
            if (duelFullyVoted) {
                const majority = computeDuelMajority(duel, votesByJury, juriesOnRound);
                const tieBreak = tieBreakers[duel.duelId] || null;
                const effectiveWinner = majority.tied ? tieBreak : majority.winnerId;
                const isTied = majority.tied && !tieBreak;
                const is1 = effectiveWinner === duel.candidate1Id;
                const is2 = effectiveWinner === duel.candidate2Id;
                const color1 = isTied ? '#c9a000' : (effectiveWinner ? (is1 ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)');
                const color2 = isTied ? '#c9a000' : (effectiveWinner ? (is2 ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)');
                const vsSpan = document.createElement('span');
                vsSpan.innerHTML = '<span style="color: ' + color1 + '; font-weight: 600;">' + escapeDuelName(name1) + '</span> <strong>vs</strong> <span style="color: ' + color2 + '; font-weight: 600;">' + escapeDuelName(name2) + '</span>';
                const statusSpan = document.createElement('span');
                statusSpan.style.color = 'var(--text-color)';
                const c1n = majority.counts[duel.candidate1Id] || 0;
                const c2n = majority.counts[duel.candidate2Id] || 0;
                if (isTied) {
                    statusSpan.innerHTML = 'Égalité (' + c1n + '-' + c2n + ')' + (isCurrentUserPresident ? ' — choisissez le gagnant' : ' — en attente du président');
                } else if (majority.tied && tieBreak) {
                    const wn = tieBreak === duel.candidate1Id ? name1 : name2;
                    statusSpan.innerHTML = 'Égalité départagée : <span style="color:var(--success-color);font-weight:600;">' + escapeDuelName(wn) + '</span>';
                } else {
                    const wn = majority.winnerId === duel.candidate1Id ? name1 : name2;
                    statusSpan.innerHTML = 'Majorité (' + c1n + '-' + c2n + ') : <span style="color:var(--success-color);font-weight:600;">' + escapeDuelName(wn) + '</span>';
                }
                card.appendChild(vsSpan);
                card.appendChild(statusSpan);
                if (isTied && isCurrentUserPresident) {
                    const wrap = document.createElement('span');
                    wrap.style.display = 'flex'; wrap.style.gap = '10px'; wrap.style.alignItems = 'center';
                    const btn1 = document.createElement('button');
                    btn1.type = 'button';
                    btn1.textContent = name1;
                    btn1.style.cssText = styleDuelChoiceButton(false, false, true, false);
                    btn1.onclick = (ev) => { ev.stopPropagation(); jurySetDuelTieBreaker(roundId, duel.duelId, duel.candidate1Id); };
                    const btn2 = document.createElement('button');
                    btn2.type = 'button';
                    btn2.textContent = name2;
                    btn2.style.cssText = styleDuelChoiceButton(false, false, true, false);
                    btn2.onclick = (ev) => { ev.stopPropagation(); jurySetDuelTieBreaker(roundId, duel.duelId, duel.candidate2Id); };
                    wrap.appendChild(btn1); wrap.appendChild(btn2);
                    card.appendChild(wrap);
                }
                listEl.appendChild(card);
                return;
            }

            // Phase de vote de CE duel — 2 clics (✓ puis confirmer) ; clic ailleurs annule
            const myPick = myVotes[duel.duelId] || null;
            const is1 = myPick === duel.candidate1Id;
            const is2 = myPick === duel.candidate2Id;
            const votedCount = countJuriesVotedOnDuel(votesByJury, duel, juriesOnRound);
            const color1 = myPick ? (is1 ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)';
            const color2 = myPick ? (is2 ? 'var(--success-color)' : 'var(--danger-color)') : 'var(--text-color)';
            const vsSpan = document.createElement('span');
            vsSpan.innerHTML = '<span style="color: ' + color1 + '; font-weight: 600;">' + escapeDuelName(name1) + '</span> <strong>vs</strong> <span style="color: ' + color2 + '; font-weight: 600;">' + escapeDuelName(name2) + '</span>';
            const winnerSpan = document.createElement('span');
            winnerSpan.style.color = 'var(--text-color)';
            if (pendingId) {
                winnerSpan.innerHTML = '<span style="color:var(--success-color);font-weight:700;">✓ Validé — cliquez encore pour confirmer votre choix</span>';
            } else if (myPick) {
                winnerSpan.textContent = 'Votre choix : ' + (is1 ? name1 : name2) + ' · votes ' + votedCount + '/' + juriesOnRound.length;
            } else {
                winnerSpan.textContent = 'Votre choix : — (2 clics) · votes ' + votedCount + '/' + juriesOnRound.length;
            }
            card.appendChild(vsSpan);
            card.appendChild(winnerSpan);
            const wrap = document.createElement('span');
            wrap.style.display = 'flex'; wrap.style.gap = '10px'; wrap.style.alignItems = 'center';
            const pending1 = pendingId === duel.candidate1Id;
            const pending2 = pendingId === duel.candidate2Id;
            const minW = duelVotePairMinWidth(name1, name2);
            wrap.setAttribute('data-min-width', minW);
            // Au 1er clic : choisi = ✓ vert, l'autre = rouge (perdant). Sinon couleurs du vote déjà confirmé.
            const btn1Selected = !pendingId && is1;
            const btn2Selected = !pendingId && is2;
            const btn1Loser = pending2 || (!pendingId && !!myPick && !is1);
            const btn2Loser = pending1 || (!pendingId && !!myPick && !is2);
            const btn1 = document.createElement('button');
            btn1.type = 'button';
            btn1.textContent = pending1 ? '✓' : name1;
            btn1.style.cssText = styleDuelChoiceButton(btn1Selected, btn1Loser, false, pending1, minW);
            btn1.setAttribute('data-is-selected', is1 ? '1' : '0');
            btn1.setAttribute('data-is-other', (!!myPick && !is1) ? '1' : '0');
            const btn2 = document.createElement('button');
            btn2.type = 'button';
            btn2.textContent = pending2 ? '✓' : name2;
            btn2.style.cssText = styleDuelChoiceButton(btn2Selected, btn2Loser, false, pending2, minW);
            btn2.setAttribute('data-is-selected', is2 ? '1' : '0');
            btn2.setAttribute('data-is-other', (!!myPick && !is2) ? '1' : '0');
            bindJuryVoteDoubleTap(btn1, duel.duelId, duel.candidate1Id, name1, winnerSpan, () => juryVoteDuelWinner(roundId, duel.duelId, duel.candidate1Id));
            bindJuryVoteDoubleTap(btn2, duel.duelId, duel.candidate2Id, name2, winnerSpan, () => juryVoteDuelWinner(roundId, duel.duelId, duel.candidate2Id));
            wrap.appendChild(btn1); wrap.appendChild(btn2);
            card.appendChild(wrap);
            listEl.appendChild(card);
        });
    } catch (err) {
        console.error(err);
        messageEl.style.display = 'block';
        messageEl.textContent = 'Erreur de chargement des duels.';
        listEl.style.display = 'none';
    }
}

/** Enregistrer le gagnant d'un duel (président uniquement, mode classique) — 1 clic. */
async function jurySetDuelWinner(roundId, duelsList, duelIndex, winnerId, autoPlayEnabled) {
    if (!isCurrentUserPresident || duelIndex < 0 || duelIndex >= duelsList.length) return;
    const d = duelsList[duelIndex];
    if (winnerId !== d.candidate1Id && winnerId !== d.candidate2Id) return;
    d.winnerId = winnerId;
    try {
        const majorityValidated = allCompleteDuelsHaveWinners(duelsList);
        await setDoc(doc(db, "duel_results", roundId), {
            duels: duelsList,
            majorityValidated,
            updatedAt: new Date()
        }, { merge: true });
        await maybeAutoPlayDuelAnimation(d, roundId, autoPlayEnabled === true);
        renderJuryDuelsPanel();
    } catch (err) {
        console.error(err);
        if (typeof customAlert === 'function') customAlert('Erreur lors de l\'enregistrement du gagnant.');
    }
}

/** Vote d'un juré pour un duel (mode majorité) — appelé après double-tap de confirmation. */
async function juryVoteDuelWinner(roundId, duelId, winnerId) {
    if (!currentJuryName || !duelId || !winnerId) return;
    try {
        const ref = doc(db, "duel_results", roundId);
        const snap = await getDoc(ref);
        if (!snap.exists() || snap.data().majorityVoteEnabled !== true) return;
        const duels = snap.data().duels || [];
        if (allCompleteDuelsHaveWinners(duels)) {
            if (typeof customAlert === 'function') customAlert('Les résultats ont déjà été validés.');
            return;
        }
        const duel = duels.find(d => d.duelId === duelId);
        if (!duel || duel.winnerId) return;
        if (winnerId !== duel.candidate1Id && winnerId !== duel.candidate2Id) return;
        await updateDoc(ref, {
            [`votes.${currentJuryName}.${duelId}`]: winnerId,
            updatedAt: new Date()
        });
        await maybeFinalizeMajorityResults(roundId);
        renderJuryDuelsPanel();
    } catch (err) {
        console.error(err);
        if (typeof customAlert === 'function') customAlert('Erreur lors de l\'enregistrement du vote.');
    }
}

/** Président : départage une égalité (1 clic) — applique aussi le gagnant. */
async function jurySetDuelTieBreaker(roundId, duelId, winnerId) {
    if (!isCurrentUserPresident || !duelId || !winnerId) return;
    try {
        const ref = doc(db, "duel_results", roundId);
        const snap = await getDoc(ref);
        if (!snap.exists() || snap.data().majorityVoteEnabled !== true) return;
        const data = snap.data();
        const duels = Array.isArray(data.duels) ? data.duels.map(d => ({ ...d })) : [];
        const duel = duels.find(d => d.duelId === duelId);
        if (!duel || duel.winnerId) return;
        if (winnerId !== duel.candidate1Id && winnerId !== duel.candidate2Id) return;
        duel.winnerId = winnerId;
        const majorityValidated = allCompleteDuelsHaveWinners(duels);
        await setDoc(ref, {
            roundId,
            duels,
            majorityVoteEnabled: true,
            majorityValidated,
            tieBreakers: { ...(data.tieBreakers || {}), [duelId]: winnerId },
            updatedAt: new Date()
        }, { merge: true });
        await maybeAutoPlayDuelAnimation(duel, roundId, data.autoPlayWinnerAnimation === true);
        // Finaliser aussi les autres duels non égalitaires éventuels
        await maybeFinalizeMajorityResults(roundId);
        renderJuryDuelsPanel();
    } catch (err) {
        console.error(err);
        if (typeof customAlert === 'function') customAlert('Erreur lors du départage.');
    }
}

/** @deprecated La majorité s'applique automatiquement ; le président ne départage que les égalités. */
async function juryValidateMajorityDuels() {
    /* no-op */
}
async function juryValidateOneMajorityDuel() {
    /* no-op */
}

/** Onglet Mon classement : 5 premières positions (1 à 5), un menu déroulant par position avec tous les candidats ; si un candidat est resélectionné à une autre position, l'ancienne se vide. */
async function renderJuryMonClassementPanel() {
    const tbody = document.getElementById('jury-mon-classement-body');
    if (!tbody) return;
    const roundId = activeRoundId || 'round1';
    let candidates = CANDIDATES.filter(c => c.tour === roundId);
    if (candidates.length === 0) {
        const candSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (candSnap.exists()) {
            CANDIDATES = candSnap.data().candidates || [];
            candidates = CANDIDATES.filter(c => c.tour === roundId);
        }
    }
    const docId = `${currentJuryName}_${roundId}`;
    const rankingSnap = await getDoc(doc(db, "jury_rankings", docId));
    const positions = rankingSnap.exists() ? { ...(rankingSnap.data().positions || {}) } : {};
    MON_CLASSEMENT_POSITIONS.forEach(p => { if (positions[p] === undefined) positions[p] = null; });

    tbody.innerHTML = '';
    MON_CLASSEMENT_POSITIONS.forEach(positionLabel => {
        const row = tbody.insertRow();
        const cellPos = row.insertCell();
        cellPos.textContent = positionLabel;
        cellPos.style.padding = '12px';
        cellPos.style.textAlign = 'center';
        cellPos.style.fontWeight = '600';
        const cellSelect = row.insertCell();
        cellSelect.style.padding = '12px';
        const select = document.createElement('select');
        select.dataset.position = positionLabel;
        select.style.width = '100%';
        select.style.padding = '8px';
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '— Aucun —';
        select.appendChild(emptyOpt);
        candidates.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = (c.id || '') + ' - ' + (c.name || c.id);
            select.appendChild(opt);
        });
        const currentVal = positions[positionLabel];
        select.value = currentVal || '';
        cellSelect.appendChild(select);

        select.addEventListener('change', async () => {
            const chosenId = select.value || null;
            const newPositions = {};
            document.querySelectorAll('#jury-mon-classement-body select[data-position]').forEach(sel => {
                newPositions[sel.getAttribute('data-position')] = sel.value || null;
            });
            newPositions[positionLabel] = chosenId;
            if (chosenId) {
                MON_CLASSEMENT_POSITIONS.forEach(p => {
                    if (p === positionLabel) return;
                    if (newPositions[p] === chosenId) {
                        newPositions[p] = null;
                        const otherSel = tbody.querySelector('select[data-position="' + p + '"]');
                        if (otherSel) otherSel.value = '';
                    }
                });
            }
            try {
                await setDoc(doc(db, "jury_rankings", docId), {
                    juryId: currentJuryName,
                    roundId,
                    positions: newPositions,
                    updatedAt: new Date()
                });
            } catch (err) {
                console.error(err);
                if (typeof customAlert === 'function') customAlert('Erreur sauvegarde : ' + err.message);
            }
        });
    });
}

/**
 * Session "Classement" : identifiant classement, code classement, lecture seule, synchronisation temps réel.
 * Onglets : Classement (global) | Mon classement (5 positions par juré, sans application de points).
 * Stockage : classements/{classementId} ; jury_rankings/{juryId_roundId} pour Mon classement.
 */
async function showClassementInterface() {
    const scoringPage = document.getElementById('scoring-page');
    let classementId = activeRoundClassementId;
    if (!classementId) {
        const activationsSnap = await getDoc(doc(db, "config", "activations"));
        if (activationsSnap.exists()) classementId = activationsSnap.data().classementIdActif || null;
    }
    const codeDisplay = activeRoundClassementCode || (classementId ? classementId : '—');

    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()"><span></span><span></span><span></span></div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle"><span>Mode sombre</span><div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()"><div class="toggle-slider"></div></div></div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        <h2 style="text-align: center; margin-bottom: var(--spacing);">Jury: <span id="current-jury-display"></span></h2>
        <h3 style="text-align: center; margin-bottom: var(--spacing); color: var(--text-color);">Classement — ${activeRoundName}</h3>
        <div class="classement-tabs" style="display: flex; gap: 0; margin-bottom: 15px; max-width: 800px; margin-left: auto; margin-right: auto;">
            <button type="button" class="classement-tab active" data-tab="classement" style="flex: 1; padding: 12px; border: 1px solid var(--border-color); border-radius: var(--radius-sm) 0 0 var(--radius-sm); background: var(--primary-color); color: white; cursor: pointer; font-weight: 600;">Classement</button>
            <button type="button" class="classement-tab" data-tab="mon-classement" style="flex: 1; padding: 12px; border: 1px solid var(--border-color); border-radius: 0 var(--radius-sm) var(--radius-sm) 0; background: var(--card-bg); color: var(--text-color); cursor: pointer;">Mon classement</button>
        </div>
        <div id="classement-tab-panel" class="classement-tab-panel" style="max-width: 800px; margin: 0 auto;">
            <p style="text-align: center; color: var(--text-secondary); margin-bottom: 15px;">Code : <strong>${codeDisplay}</strong> · Lecture seule · Mise à jour en temps réel</p>
            <div id="classement-container" style="max-width: 800px; margin: 0 auto; background: var(--card-bg); border-radius: var(--radius); padding: var(--spacing); box-shadow: var(--shadow-md);">
            <p id="classement-loading" style="text-align: center; color: var(--text-secondary);">Chargement du classement…</p>
            <table id="classement-table" style="width: 100%; border-collapse: collapse; display: none;">
                <thead><tr id="classement-thead-row" style="background: var(--neutral-color); color: white;"><th style="padding: 12px; text-align: center;">Rang</th><th style="padding: 12px; text-align: left;">Candidat</th><th style="padding: 12px; text-align: center;">Score</th></tr></thead>
                <tbody id="classement-body"></tbody>
            </table>
            <p id="classement-empty" style="text-align: center; color: var(--text-secondary); display: none;">Aucun classement pour l’instant.</p>
            </div>
        </div>
        <div id="mon-classement-tab-panel" class="classement-tab-panel" style="display: none; max-width: 800px; margin: 0 auto; background: var(--card-bg); border-radius: var(--radius); padding: var(--spacing); box-shadow: var(--shadow-md);">
            <p style="text-align: center; color: var(--text-secondary); margin-bottom: 15px;">Votre classement personnel : 5 premières positions (1 à 5). Chaque menu propose tous les candidats ; si vous placez un candidat à une autre position, son ancienne position se vide.</p>
            <table id="mon-classement-table" style="width: 100%; border-collapse: collapse;">
                <thead><tr style="background: var(--neutral-color); color: white;"><th style="padding: 12px; text-align: center;">Position</th><th style="padding: 12px; text-align: left;">Candidat</th></tr></thead>
                <tbody id="mon-classement-body"></tbody>
            </table>
        </div>
    `;

    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) roundDisplay.textContent = activeRoundName ? `Tour : ${activeRoundName}` : '';
    if (typeof initTheme === 'function') initTheme();

    // Onglets Classement / Mon classement
    const tabButtons = scoringPage.querySelectorAll('.classement-tab');
    const panelClassement = document.getElementById('classement-tab-panel');
    const panelMonClassement = document.getElementById('mon-classement-tab-panel');
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-tab');
            tabButtons.forEach(b => {
                b.classList.remove('active');
                b.style.background = b.getAttribute('data-tab') === 'classement' ? 'var(--card-bg)' : 'var(--card-bg)';
                b.style.color = 'var(--text-color)';
                b.style.fontWeight = 'normal';
            });
            btn.classList.add('active');
            btn.style.background = 'var(--primary-color)';
            btn.style.color = 'white';
            btn.style.fontWeight = '600';
            if (tab === 'classement') {
                if (panelClassement) panelClassement.style.display = 'block';
                if (panelMonClassement) panelMonClassement.style.display = 'none';
            } else {
                if (panelClassement) panelClassement.style.display = 'none';
                if (panelMonClassement) {
                    panelMonClassement.style.display = 'block';
                    renderMonClassementPanel();
                }
            }
        });
    });

    const BONUS_VICTOIRE_FACTOR = 1.10;
    let lastRenderedClassementEntries = null;

    function getEntryDisplayScore(entry) {
        return entry.score_affiché != null ? entry.score_affiché : (entry.score_appliqué != null ? entry.score_appliqué : (entry.score_base != null ? entry.score_base : (entry.score != null ? entry.score : 0)));
    }

    /** Score final uniquement (score_affiché puis score_appliqué) — pour le tri. Mise à jour du classement uniquement par activation. */
    function getScoreFinal(entry) {
        const v = entry.score_affiché != null ? entry.score_affiché : (entry.score_appliqué != null ? entry.score_appliqué : 0);
        return typeof v === 'number' ? v : parseFloat(v) || 0;
    }

    function renderClassement(data, opts) {
        const fromAdmin = opts && opts.fromAdmin === true;
        const tbody = document.getElementById('classement-body');
        const theadRow = document.getElementById('classement-thead-row');
        const loadingEl = document.getElementById('classement-loading');
        const tableEl = document.getElementById('classement-table');
        const emptyEl = document.getElementById('classement-empty');
        if (!tbody) return;
        if (!data || !data.entries || data.entries.length === 0) {
            if (loadingEl) loadingEl.style.display = 'none';
            if (tableEl) tableEl.style.display = 'none';
            if (emptyEl) { emptyEl.style.display = 'block'; emptyEl.textContent = 'Aucun classement pour l’instant.'; }
            previousClassementEntriesForOvertake = null;
            lastRenderedClassementEntries = null;
            return;
        }
        if (loadingEl) loadingEl.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'none';
        if (tableEl) tableEl.style.display = 'table';
        const oldRankByCandidate = {};
        if (previousClassementEntriesForOvertake) {
            previousClassementEntriesForOvertake.forEach(e => { oldRankByCandidate[e.candidateId] = e.rank != null ? e.rank : 0; });
        }
        if (theadRow && isCurrentUserPresident) {
            if (!theadRow.querySelector('th.classement-bonus-header')) {
                const th = document.createElement('th');
                th.className = 'classement-bonus-header';
                th.style.cssText = 'padding: 12px; text-align: center;';
                th.textContent = 'Bonus';
                theadRow.appendChild(th);
            }
        } else if (theadRow) {
            const bonusTh = theadRow.querySelector('th.classement-bonus-header');
            if (bonusTh) bonusTh.remove();
        }
        tbody.innerHTML = '';
        const sortedEntries = [...data.entries].sort((a, b) => getScoreFinal(b) - getScoreFinal(a));
        const numQualified = activeRoundNextCandidates === 'ALL' ? sortedEntries.length : (parseInt(activeRoundNextCandidates, 10) || 0);
        sortedEntries.forEach((entry, i) => {
            const row = tbody.insertRow();
            const newRank = i + 1;
            if (previousClassementEntriesForOvertake && oldRankByCandidate[entry.candidateId] != null && newRank < oldRankByCandidate[entry.candidateId]) {
                row.classList.add('row-overtake');
            }
            if (fromAdmin && previousClassementEntriesForOvertake && oldRankByCandidate[entry.candidateId] != null && newRank > oldRankByCandidate[entry.candidateId]) {
                row.classList.add('classement-row-overtaken');
            }
            if (i < numQualified) row.classList.add('classement-row-qualified');
            const rankCell = row.insertCell();
            rankCell.textContent = newRank;
            rankCell.style.padding = '12px';
            rankCell.style.textAlign = 'center';
            const nameCell = row.insertCell();
            nameCell.textContent = entry.name || entry.candidateId || '—';
            nameCell.style.padding = '12px';
            const scoreCell = row.insertCell();
            const scoreAffiche = getEntryDisplayScore(entry);
            scoreCell.textContent = scoreAffiche != null ? scoreAffiche : '—';
            scoreCell.style.padding = '12px';
            scoreCell.style.textAlign = 'center';
            if (isCurrentUserPresident) {
                const bonusCell = row.insertCell();
                bonusCell.style.padding = '12px';
                bonusCell.style.textAlign = 'center';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = '+ Bonus victoire';
                btn.className = 'bonus-victoire-btn';
                btn.onclick = () => applyBonusVictoire(classementId, entry.candidateId);
                bonusCell.appendChild(btn);
            }
        });
        lastRenderedClassementEntries = sortedEntries.map((e, i) => ({ ...e, rank: i + 1 }));
        previousClassementEntriesForOvertake = null;
    }

    function getEntryScore(e) {
        return e.score_affiché != null ? e.score_affiché : (e.score_appliqué != null ? e.score_appliqué : (e.score_base != null ? e.score_base : (e.score != null ? e.score : 0)));
    }

    window.applyBonusVictoire = async function(cId, candidateId) {
        if (!cId || !candidateId) return;
        try {
            const snap = await getDoc(doc(db, "classements", cId));
            if (!snap.exists()) return;
            const data = snap.data();
            const entries = [...(data.entries || [])];
            const entry = entries.find(e => e.candidateId === candidateId);
            if (!entry) return;
            const currentScore = getEntryScore(entry);
            const numScore = typeof currentScore === 'number' ? currentScore : parseFloat(currentScore) || 0;
            const newScore = Math.round(numScore * BONUS_VICTOIRE_FACTOR * 100) / 100;
            entry.score_appliqué = newScore;
            entry.score_affiché = newScore;
            entries.sort((a, b) => getEntryScore(b) - getEntryScore(a));
            entries.forEach((e, i) => { e.rank = i + 1; });
            previousClassementEntriesForOvertake = snap.data().entries || [];
            await setDoc(doc(db, "classements", cId), { ...data, entries, lastUpdateSource: 'president_bonus', updatedAt: new Date() });
        } catch (err) {
            console.error(err);
            if (typeof customAlert === 'function') customAlert('Erreur lors de l\'application du bonus : ' + err.message);
            else alert('Erreur : ' + err.message);
        }
    };

    /** Collection jury_rankings : document id = juryId_roundId, champs juryId, roundId, positions { "10": candidateId|null, ... }, updatedAt. */
    async function renderMonClassementPanel() {
        const tbody = document.getElementById('mon-classement-body');
        if (!tbody) return;
        const roundId = activeRoundId || 'round1';
        let candidates = CANDIDATES.filter(c => c.tour === roundId);
        if (candidates.length === 0) {
            const candSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
            if (candSnap.exists()) {
                CANDIDATES = candSnap.data().candidates || [];
                candidates = CANDIDATES.filter(c => c.tour === roundId);
            }
        }
        const docId = `${currentJuryName}_${roundId}`;
        const rankingSnap = await getDoc(doc(db, "jury_rankings", docId));
        const positions = rankingSnap.exists() ? { ...(rankingSnap.data().positions || {}) } : {};
        MON_CLASSEMENT_POSITIONS.forEach(p => { if (positions[p] === undefined) positions[p] = null; });

        tbody.innerHTML = '';
        MON_CLASSEMENT_POSITIONS.forEach(positionLabel => {
            const row = tbody.insertRow();
            const cellPos = row.insertCell();
            cellPos.textContent = positionLabel;
            cellPos.style.padding = '12px';
            cellPos.style.textAlign = 'center';
            cellPos.style.fontWeight = '600';
            const cellSelect = row.insertCell();
            cellSelect.style.padding = '12px';
            const select = document.createElement('select');
            select.dataset.position = positionLabel;
            select.style.width = '100%';
            select.style.padding = '8px';
            const emptyOpt = document.createElement('option');
            emptyOpt.value = '';
            emptyOpt.textContent = '— Aucun —';
            select.appendChild(emptyOpt);
            candidates.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.id;
                opt.textContent = `${c.id} - ${c.name || c.id}`;
                select.appendChild(opt);
            });
            const currentVal = positions[positionLabel];
            select.value = currentVal || '';
            cellSelect.appendChild(select);

            select.addEventListener('change', async () => {
                const chosenId = select.value || null;
                const newPositions = {};
                MON_CLASSEMENT_POSITIONS.forEach(p => {
                    const sel = tbody.closest('table').querySelector(`select[data-position="${p}"]`);
                    newPositions[p] = (sel && sel.value) ? sel.value : null;
                });
                newPositions[positionLabel] = chosenId;
                if (chosenId) {
                    MON_CLASSEMENT_POSITIONS.forEach(p => {
                        if (p === positionLabel) return;
                        if (newPositions[p] === chosenId) {
                            newPositions[p] = null;
                            const otherSel = tbody.closest('table').querySelector(`select[data-position="${p}"]`);
                            if (otherSel) otherSel.value = '';
                        }
                    });
                }
                try {
                    await setDoc(doc(db, "jury_rankings", docId), {
                        juryId: currentJuryName,
                        roundId,
                        positions: newPositions,
                        updatedAt: new Date()
                    });
                } catch (err) {
                    console.error(err);
                    if (typeof customAlert === 'function') customAlert('Erreur sauvegarde : ' + err.message);
                    else alert('Erreur : ' + err.message);
                }
            });
        });
    }

    if (!classementId) {
        renderClassement(null);
        return;
    }

    if (classementListener) {
        classementListener();
        classementListener = null;
    }
    classementListener = onSnapshot(doc(db, "classements", classementId), (snap) => {
        if (!snap.exists()) {
            renderClassement(null);
            return;
        }
        previousClassementEntriesForOvertake = lastRenderedClassementEntries;
        const data = snap.data();
        const fromAdmin = data.lastUpdateSource === 'admin_activation';
        renderClassement(data, { fromAdmin });
    }, (err) => {
        console.error('Erreur classement:', err);
        document.getElementById('classement-loading').textContent = 'Erreur de chargement du classement.';
    });
}

/**
 * Interface pour Repêchage
 * Système à deux colonnes : Qualifiés (note 1) / Éliminés (note 0)
 */
async function showRepechageInterface() {
    const scoringPage = document.getElementById('scoring-page');
    
    // Charger les candidats du tour actif
    const docSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
    if (docSnap.exists()) CANDIDATES = docSnap.data().candidates || [];
    
    // Charger la configuration des tours pour trouver le tour précédent
    const roundsSnap = await getDoc(doc(db, "config", "rounds"));
    let previousRoundId = null;
    let numToQualify = 0;
    if (roundsSnap.exists()) {
        const rounds = roundsSnap.data().rounds || [];
        ROUNDS = rounds;
        const sortedRounds = [...rounds].sort((a, b) => a.order - b.order);
        const currentRoundIndex = sortedRounds.findIndex(r => r.id === activeRoundId);
        
        if (currentRoundIndex > 0) {
            previousRoundId = sortedRounds[currentRoundIndex - 1].id;
            const currentRound = sortedRounds[currentRoundIndex];
            numToQualify = parseInt(currentRound.nextRoundCandidates) || 0;
        }
    }

    const activeCandidates = includeMysteryCandidatesInRepechage(CANDIDATES.filter(c => c.tour === activeRoundId));
    
    // Charger les scores du tour précédent pour calculer le classement initial
    let initiallyQualifiedSet = new Set();
    if (previousRoundId) {
        const prevScoresQuery = query(
            collection(db, "scores"),
            where("roundId", "==", previousRoundId)
        );
        const prevScoresSnap = await getDocs(prevScoresQuery);
        
        // Calculer les scores totaux pour chaque candidat
        const candidateScores = {};
        prevScoresSnap.forEach(docSnap => {
            const data = docSnap.data();
            if (!candidateScores[data.candidateId]) {
                candidateScores[data.candidateId] = { id: data.candidateId, total: 0 };
            }
            
            const s1 = parseFloat(data.score1) || 0;
            const s2 = parseFloat(data.score2) || 0;
            
            // Si EL, contribution = 0
            if (data.score1 === 'EL' || data.score2 === 'EL') {
                candidateScores[data.candidateId].total += 0;
            } else if (data.score1 !== '-' && data.score2 !== '-') {
                candidateScores[data.candidateId].total += (s1 * 3 + s2);
            }
        });
        
        const sortedCandidates = Object.values(candidateScores).sort((a, b) => b.total - a.total);
        window.repechageRankOrder = sortedCandidates.map(c => c.id);
        pickRepechagePreQualifiedIds(sortedCandidates, numToQualify).forEach(id => {
            initiallyQualifiedSet.add(id);
        });
    }
    
    // Stocker globalement pour renderRepechageLists
    window.repechageInitiallyQualified = initiallyQualifiedSet;
    
    // Charger les scores existants pour ce jury
    const q = query(
        collection(db, "scores"),
        where("juryId", "==", currentJuryName),
        where("roundId", "==", activeRoundId)
    );
    const scoresSnap = await getDocs(q);
    const existingScores = {};
    scoresSnap.forEach(docSnap => {
        const data = docSnap.data();
        // Seuls les déplacements manuels du jury surchargent la pré-sélection (égalité à la charnière, etc.)
        existingScores[data.candidateId] = {
            score: data.score1,
            manual: data.repechageManual === true
        };
    });
    
    // Initialiser les listes : pré-qualification (+ overrides manuels uniquement)
    assignRepechageColumns(activeCandidates, existingScores, initiallyQualifiedSet);
    
    // Afficher l'interface
    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()">
                <span></span>
                <span></span>
                <span></span>
            </div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()">
                        <div class="toggle-slider"></div>
                    </div>
                </div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        
        <h2 style="text-align: center; margin-bottom: var(--spacing);">
            Jury: <span id="current-jury-display"></span>
        </h2>
        
        <h3 style="text-align: center; margin-bottom: var(--spacing); color: var(--text-color);">
            Repêchage - Sélectionner exactement ${activeRoundNextCandidates === 'ALL' ? 'tous les' : activeRoundNextCandidates} candidat(s) qualifié(s)
        </h3>
        
        <p style="text-align: center; color: var(--text-secondary); margin-bottom: 10px;">
            Cliquez sur un candidat pour choisir entre <strong>Qualifié</strong> et <strong>Éliminé</strong>
        </p>
        <p style="text-align: center; color: var(--text-secondary); font-size: 0.9em; margin-bottom: 20px;">
            <span style="color: #28a745;">■ Vert</span> = Initialement qualifié • 
            <span style="color: #dc3545;">■ Rouge</span> = Initialement éliminé
            <br>En cas d'égalité à la charnière, tous les ex æquo sont pré-éliminés (à départager manuellement).
        </p>
        
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--spacing); margin-bottom: var(--spacing);">
            <div style="border: 2px solid var(--success-color); border-radius: var(--radius); padding: var(--spacing); background: var(--card-bg);">
                <h4 style="text-align: center; color: var(--success-color); margin-bottom: 10px;">✓ Qualifiés - <span id="qualified-count">0</span>/${activeRoundNextCandidates === 'ALL' ? 'Tous' : activeRoundNextCandidates}</h4>
                <div id="qualified-list" style="min-height: 200px;">
                    <!-- Liste des qualifiés -->
                </div>
            </div>
            
            <div style="border: 2px solid var(--danger-color); border-radius: var(--radius); padding: var(--spacing); background: var(--card-bg);">
                <h4 style="text-align: center; color: var(--danger-color); margin-bottom: 10px;">✗ Éliminés - <span id="eliminated-count">0</span></h4>
                <div id="eliminated-list" style="min-height: 200px;">
                    <!-- Liste des éliminés -->
                </div>
            </div>
        </div>
        
        <p style="text-align: center; color: var(--text-secondary); margin: 20px 0 10px 0; font-size: 0.9em; padding: 10px; background: var(--bg-secondary); border-radius: var(--radius);">
            ℹ️ Vos votes sont automatiquement sauvegardés. Cliquez ci-dessous pour <strong>finaliser</strong> et mettre à jour les statuts des candidats.
        </p>
        
        <p id="repechage-help-text" style="display: none;"></p>
        
        <button id="repechage-validate-button" style="width: 100%; padding: 15px; font-size: 1.1em; background: var(--primary-color); color: white; border: none; border-radius: var(--radius); cursor: pointer; opacity: 0.5;" disabled>
            ✓ Finaliser et valider les statuts
        </button>
    `;
    
    // Mettre à jour les informations affichées
    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) {
        roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    }
    
    // Initialiser le thème
    initTheme();
    
    // Afficher les listes
    renderRepechageLists();
    
    // Event listener pour le bouton de validation
    document.getElementById('repechage-validate-button').addEventListener('click', confirmRepechage);
    
    // Listener en temps réel pour détecter les changements de scores
    setupRepechageListener();
}

/**
 * Écouter les changements de scores en temps réel pour le repêchage
 */
function setupRepechageListener() {
    // Si un listener existe déjà, le désactiver
    if (repechageScoresListener) {
        repechageScoresListener();
        repechageScoresListener = null;
    }
    
    // Créer un nouveau listener pour les scores de ce jury sur ce tour
    const q = query(
        collection(db, "scores"),
        where("juryId", "==", currentJuryName),
        where("roundId", "==", activeRoundId)
    );
    
    let isFirstSnapshot = true;
    
    repechageScoresListener = onSnapshot(q, async (snapshot) => {
        // Ignorer le premier appel (état initial)
        if (isFirstSnapshot) {
            isFirstSnapshot = false;
            return;
        }
        
        // Vérifier s'il y a eu des changements
        const changes = snapshot.docChanges();
        if (changes.length === 0) return;
        
        console.log('🔄 Changements détectés dans les scores de repêchage');
        
        // Charger tous les candidats du tour actif
        const docSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (!docSnap.exists()) return;
        
        const allCandidates = docSnap.data().candidates || [];
        CANDIDATES = allCandidates;
        const activeCandidates = includeMysteryCandidatesInRepechage(allCandidates.filter(c => c.tour === activeRoundId));
        
        // Construire un map des scores existants (overrides manuels uniquement)
        const existingScores = {};
        snapshot.forEach(docSnap => {
            const data = docSnap.data();
            existingScores[data.candidateId] = {
                score: data.score1,
                manual: data.repechageManual === true
            };
        });
        
        const initiallyQualified = window.repechageInitiallyQualified || new Set();
        assignRepechageColumns(activeCandidates, existingScores, initiallyQualified);
        
        // Rafraîchir l'affichage
        renderRepechageLists();
    }, (error) => {
        console.error('Erreur lors de l\'écoute des scores de repêchage:', error);
    });
}

/**
 * Afficher les listes de candidats pour le repêchage
 */
function renderRepechageLists() {
    const qualifiedList = document.getElementById('qualified-list');
    const eliminatedList = document.getElementById('eliminated-list');
    
    // Récupérer les candidats initialement qualifiés
    const initiallyQualified = window.repechageInitiallyQualified || new Set();
    
    // Trier les candidats par ID
    const sortedQualified = repechageQualified.map(id => CANDIDATES.find(c => c.id === id)).filter(Boolean).sort((a, b) => parseInt(a.id) - parseInt(b.id));
    const sortedEliminated = repechageEliminated.map(id => CANDIDATES.find(c => c.id === id)).filter(Boolean).sort((a, b) => parseInt(a.id) - parseInt(b.id));
    
    // Afficher les qualifiés
    qualifiedList.innerHTML = sortedQualified.map(c => {
        // Vert si initialement qualifié, rouge si initialement éliminé
        const nameColor = repechageSetHasId(initiallyQualified, c.id) ? '#28a745' : '#dc3545';
        return `
            <div style="padding: 10px; margin: 5px 0; background: var(--input-bg); border-radius: var(--radius); cursor: pointer; display: flex; justify-content: space-between; align-items: center;" onclick="moveToEliminated('${c.id}')">
                <span style="color: ${nameColor}; font-weight: 500;"><strong>${c.id}</strong> - ${c.name}</span>
                <span style="color: var(--danger-color); font-weight: 500;">→ Éliminer</span>
            </div>
        `;
    }).join('');
    
    // Afficher les éliminés
    eliminatedList.innerHTML = sortedEliminated.map(c => {
        // Vert si initialement qualifié, rouge si initialement éliminé
        const nameColor = repechageSetHasId(initiallyQualified, c.id) ? '#28a745' : '#dc3545';
        return `
            <div style="padding: 10px; margin: 5px 0; background: var(--input-bg); border-radius: var(--radius); cursor: pointer; display: flex; justify-content: space-between; align-items: center;" onclick="moveToQualified('${c.id}')">
                <span style="color: ${nameColor}; font-weight: 500;"><strong>${c.id}</strong> - ${c.name}</span>
                <span style="color: var(--success-color); font-weight: 500;">← Qualifier</span>
            </div>
        `;
    }).join('');
    
    // Mettre à jour les compteurs
    document.getElementById('qualified-count').textContent = repechageQualified.length;
    document.getElementById('eliminated-count').textContent = repechageEliminated.length;
    
    // Activer/désactiver le bouton de validation selon le nombre requis
    const validateBtn = document.getElementById('repechage-validate-button');
    if (validateBtn) {
        const expectedCount = getRepechageExpectedQualifiedCount();
        
        const isValid = repechageQualified.length === expectedCount;
        
        validateBtn.disabled = !isValid;
        validateBtn.style.opacity = isValid ? '1' : '0.5';
        validateBtn.style.cursor = isValid ? 'pointer' : 'not-allowed';
        
        // Afficher un message d'aide si le nombre n'est pas correct
        const helpText = document.getElementById('repechage-help-text');
        if (helpText) {
            if (isValid) {
                helpText.textContent = '';
                helpText.style.display = 'none';
            } else {
                helpText.textContent = `⚠️ Vous devez sélectionner exactement ${expectedCount} candidat(s) qualifié(s) pour valider.`;
                helpText.style.display = 'block';
                helpText.style.color = 'var(--warning-color)';
                helpText.style.textAlign = 'center';
                helpText.style.marginTop = '10px';
                helpText.style.fontWeight = '600';
            }
        }
    }
}

/**
 * Déplacer un candidat vers la liste des qualifiés (note 1)
 */
function isMysteryCandidateForRepechage(candidateId) {
    return (ROUNDS || []).some(r => r && r.hideFirstCandidate && String(r.mysteryCandidateId) === String(candidateId));
}

function repechageSetHasId(set, id) {
    if (!set) return false;
    if (set.has(id) || set.has(String(id))) return true;
    for (const x of set) {
        if (String(x) === String(id)) return true;
    }
    return false;
}

/**
 * Pré-qualifie les N premiers du tour précédent.
 * En cas d'égalité à la charnière (même score que le N-ième, partagé avec des candidats hors top N),
 * tous les candidats à ce score sont pré-éliminés ; seuls ceux strictement au-dessus restent pré-qualifiés.
 * @param {Array<{id: string, total: number}>} sortedCandidates - déjà triés par total décroissant
 */
function pickRepechagePreQualifiedIds(sortedCandidates, n) {
    const set = new Set();
    const limit = parseInt(n, 10) || 0;
    if (limit <= 0) return set;

    const eligible = [];
    for (const entry of sortedCandidates || []) {
        if (!entry) continue;
        const rawId = entry.id;
        if (isMysteryCandidateForRepechage(rawId)) continue;
        const c = (CANDIDATES || []).find(x => String(x.id) === String(rawId));
        eligible.push({ id: c ? c.id : rawId, total: Number(entry.total) || 0 });
    }

    if (eligible.length === 0) return set;
    if (eligible.length <= limit) {
        eligible.forEach(e => set.add(e.id));
        return set;
    }

    const cutoffScore = eligible[limit - 1].total;
    const tieAcrossBoundary = eligible.slice(limit).some(e => e.total === cutoffScore);

    if (tieAcrossBoundary) {
        eligible.filter(e => e.total > cutoffScore).forEach(e => set.add(e.id));
    } else {
        eligible.slice(0, limit).forEach(e => set.add(e.id));
    }
    return set;
}

function resolveRepechageScoreEntry(existingScores, candidateId) {
    if (!existingScores) return undefined;
    let entry = existingScores[candidateId];
    if (entry === undefined) entry = existingScores[String(candidateId)];
    return entry;
}

function assignRepechageColumns(activeCandidates, existingScores, initiallyQualifiedSet) {
    repechageQualified = [];
    repechageEliminated = [];
    const n = getRepechageExpectedQualifiedCount();
    (activeCandidates || []).forEach(c => {
        if (!c) return;
        if (isMysteryCandidateForRepechage(c.id)) {
            repechageEliminated.push(c.id);
            return;
        }
        // Par défaut : pré-sélection (ex æquo à la charnière → éliminés).
        // Un score Firebase ne compte que s'il a été posé manuellement par le jury.
        const entry = resolveRepechageScoreEntry(existingScores, c.id);
        let score;
        if (entry && typeof entry === 'object' && entry.manual === true && (entry.score === '1' || entry.score === '0')) {
            score = entry.score;
        } else {
            score = repechageSetHasId(initiallyQualifiedSet, c.id) ? '1' : '0';
        }
        if (score === '1') repechageQualified.push(c.id);
        else repechageEliminated.push(c.id);
    });
    enforceMysteryCandidateRepechageLists();
    const mysteryCount = (activeCandidates || []).filter(c => c && isMysteryCandidateForRepechage(c.id)).length;
    let toFill = n > 0 ? Math.min(Math.max(0, n - repechageQualified.length), mysteryCount) : 0;
    if (toFill > 0) {
        const order = window.repechageRankOrder || [];
        const rankedEliminated = repechageEliminated
            .filter(id => !isMysteryCandidateForRepechage(id) && repechageSetHasId(initiallyQualifiedSet, id))
            .sort((a, b) => {
                const ia = order.findIndex(x => String(x) === String(a));
                const ib = order.findIndex(x => String(x) === String(b));
                const ra = ia === -1 ? Number.MAX_SAFE_INTEGER : ia;
                const rb = ib === -1 ? Number.MAX_SAFE_INTEGER : ib;
                return rb - ra;
            });
        for (const id of rankedEliminated) {
            if (toFill <= 0) break;
            const qi = repechageEliminated.findIndex(x => String(x) === String(id));
            if (qi > -1) repechageEliminated.splice(qi, 1);
            repechageQualified.push(id);
            toFill--;
        }
    }
}

function includeMysteryCandidatesInRepechage(list) {
    const out = [...(list || [])];
    const seen = new Set(out.map(c => String(c.id)));
    (ROUNDS || []).forEach(r => {
        if (!r || !r.hideFirstCandidate || r.mysteryCandidateId == null || r.mysteryCandidateId === '') return;
        const id = String(r.mysteryCandidateId);
        if (seen.has(id)) return;
        const c = (CANDIDATES || []).find(x => String(x.id) === id);
        if (c) {
            out.push(c);
            seen.add(id);
        }
    });
    return out;
}

function getRepechageExpectedQualifiedCount() {
    if (activeRoundNextCandidates === 'ALL') {
        const mysteryN = [...(repechageQualified || []), ...(repechageEliminated || [])]
            .filter(id => isMysteryCandidateForRepechage(id)).length;
        return Math.max(0, (repechageQualified.length + repechageEliminated.length) - mysteryN);
    }
    return parseInt(activeRoundNextCandidates) || 0;
}

function enforceMysteryCandidateRepechageLists() {
    const mysteryIds = [];
    (ROUNDS || []).forEach(r => {
        if (r && r.hideFirstCandidate && r.mysteryCandidateId != null && r.mysteryCandidateId !== '') {
            mysteryIds.push(String(r.mysteryCandidateId));
        }
    });
    mysteryIds.forEach(id => {
        const c = (CANDIDATES || []).find(x => String(x.id) === id);
        const realId = c ? c.id : id;
        const qi = repechageQualified.findIndex(x => String(x) === String(realId));
        if (qi > -1) repechageQualified.splice(qi, 1);
        if (!repechageEliminated.some(x => String(x) === String(realId))) repechageEliminated.push(realId);
    });
}

window.moveToQualified = async function(candidateId) {
    if (isMysteryCandidateForRepechage(candidateId)) return;
    const index = repechageEliminated.indexOf(candidateId);
    if (index > -1) {
        repechageEliminated.splice(index, 1);
        repechageQualified.push(candidateId);
        renderRepechageLists();
        
        // Mettre à jour immédiatement le score dans Firebase
        await updateRepechageScore(candidateId, '1');
    }
};

/**
 * Déplacer un candidat vers la liste des éliminés (note 0)
 */
window.moveToEliminated = async function(candidateId) {
    if (isMysteryCandidateForRepechage(candidateId)) return;
    const index = repechageQualified.indexOf(candidateId);
    if (index > -1) {
        repechageQualified.splice(index, 1);
        repechageEliminated.push(candidateId);
        renderRepechageLists();
        
        // Mettre à jour immédiatement le score dans Firebase
        await updateRepechageScore(candidateId, '0');
    }
};

/**
 * Mettre à jour le score de repêchage pour un candidat
 */
async function updateRepechageScore(candidateId, scoreValue) {
    try {
        // Récupérer le nom du jury
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
        
        // Chercher si un score existe déjà
        const q = query(
            collection(db, "scores"),
            where("candidateId", "==", candidateId),
            where("juryId", "==", currentJuryName),
            where("roundId", "==", activeRoundId)
        );
        const existingScores = await getDocs(q);
        
        const v = scoreValue === 'EL' || scoreValue === '-' ? 0 : (Number(scoreValue) * 3) + Number(scoreValue);
        const scoreData = {
            juryId: currentJuryName,
            juryName: juryName,
            candidateId: candidateId,
            roundId: activeRoundId,
            score1: scoreValue,
            score2: scoreValue, // Les deux scores sont identiques pour le repêchage
            score_base: v,
            // Marque un choix jury (sinon la pré-sélection / égalités reprennent le dessus)
            repechageManual: true,
            timestamp: new Date()
        };
        
        if (!existingScores.empty) {
            // Mettre à jour le score existant
            const existingDoc = existingScores.docs[0];
            await setDoc(doc(db, "scores", existingDoc.id), scoreData);
        } else {
            // Créer un nouveau score
            await addDoc(collection(db, "scores"), scoreData);
        }
        
        console.log(`✅ Score mis à jour: ${candidateId} = ${scoreValue}`);
    } catch (e) {
        console.error('Erreur lors de la mise à jour du score:', e);
    }
}

/**
 * Afficher le podium après la validation du repêchage
 */
async function showRepechagePodium() {
    const scoringPage = document.getElementById('scoring-page');
    
    // Charger tous les candidats
    const candidatesDoc = await getDoc(doc(db, "candidats", "liste_actuelle"));
    if (!candidatesDoc.exists()) {
        await customAlert('Erreur : Impossible de charger les candidats.');
        return;
    }
    const allCandidates = candidatesDoc.data().candidates || [];
    
    // Charger la configuration pour trouver le tour précédent
    const roundsSnap = await getDoc(doc(db, "config", "rounds"));
    let previousRoundId = null;
    if (roundsSnap.exists()) {
        const rounds = roundsSnap.data().rounds || [];
        const sortedRounds = [...rounds].sort((a, b) => a.order - b.order);
        const currentRoundIndex = sortedRounds.findIndex(r => r.id === activeRoundId);
        if (currentRoundIndex > 0) {
            previousRoundId = sortedRounds[currentRoundIndex - 1].id;
        }
    }
    
    // Charger les scores du tour de repêchage (votes du président)
    const repechageScoresQuery = query(
        collection(db, "scores"),
        where("roundId", "==", activeRoundId)
    );
    const repechageScoresSnap = await getDocs(repechageScoresQuery);
    
    // Charger les jurys pour identifier le président
    const accountsSnap = await getDocs(collection(db, "accounts"));
    let president = null;
    accountsSnap.forEach(docSnap => {
        const data = docSnap.data();
        if (data.isPresident) {
            president = { id: docSnap.id, name: data.name };
        }
    });
    
    // Construire les données agrégées
    const aggregatedData = {};
    allCandidates.forEach(c => {
        aggregatedData[c.id] = { 
            id: c.id,
            name: c.name, 
            status: c.status,
            tour: c.tour,
            total: 0, 
            juryScores: {}, 
            hasScores: false 
        };
    });
    
    // Ajouter les scores de repêchage (votes du président)
    repechageScoresSnap.forEach(docSnap => {
        const data = docSnap.data();
        if (aggregatedData[data.candidateId] && president) {
            aggregatedData[data.candidateId].juryScores[president.name] = data;
        }
    });
    
    // Charger les scores du tour précédent
    let previousRoundScores = {};
    let previousRoundJuries = [];
    if (previousRoundId) {
        const prevQuery = query(
            collection(db, "scores"),
            where("roundId", "==", previousRoundId)
        );
        const prevQuerySnapshot = await getDocs(prevQuery);
        
        const previousRoundJuriesSet = new Set();
        prevQuerySnapshot.forEach(docSnap => {
            const data = docSnap.data();
            const juryId = data.juryId || data.juryName;
            previousRoundJuriesSet.add(juryId);
            
            if (!previousRoundScores[data.candidateId]) {
                previousRoundScores[data.candidateId] = {};
            }
            previousRoundScores[data.candidateId][juryId] = {
                score1: data.score1,
                score2: data.score2,
                juryName: data.juryName
            };
        });
        
        // Récupérer la liste des jurys du tour précédent
        accountsSnap.forEach(docSnap => {
            const juryId = docSnap.id;
            if (previousRoundJuriesSet.has(juryId)) {
                previousRoundJuries.push({ 
                    id: juryId, 
                    name: docSnap.data().name 
                });
            }
        });
    }
    
    // Calculer les scores pour chaque candidat (même logique que l'admin)
    allCandidates.forEach(c => {
        let totalScore = 0;
        let hasScores = false;
        
        if (president) {
            // Pour le repêchage, vérifier d'abord le vote du président
            const presidentScore = aggregatedData[c.id].juryScores[president.name];
            let presidentVote = null;
            
            if (presidentScore && presidentScore.score1 !== '-') {
                presidentVote = presidentScore.score1; // '0' ou '1'
            }
            
            // Si le président a voté "0" (éliminé), le score est 0
            if (presidentVote === '0') {
                totalScore = 0;
                hasScores = true;
            }
            // Si le président a voté "1" (qualifié) ou n'a pas encore voté, utiliser le score du tour précédent
            else {
                previousRoundJuries.forEach(jury => {
                    const scores = previousRoundScores[c.id]?.[jury.id];
                    if (scores) {
                        if (scores.score1 !== '-' && scores.score2 !== '-') {
                            hasScores = true;
                            
                            // Règle : si un jury met "EL", toute sa notation = 0
                            if (scores.score1 === 'EL' || scores.score2 === 'EL') {
                                totalScore += 0;
                            } else {
                                const s1 = parseFloat(scores.score1) || 0;
                                const s2 = parseFloat(scores.score2) || 0;
                                totalScore += (s1 * 3 + s2);
                            }
                        }
                    }
                });
            }
        }
        
        aggregatedData[c.id].total = totalScore;
        aggregatedData[c.id].hasScores = hasScores;
    });
    
    // Filtrer et trier les candidats (même logique que renderPodium de l'admin)
    let candidateScores = Object.values(aggregatedData).filter(c => {
        // Inclure uniquement les candidats du tour de repêchage qui ne sont pas éliminés
        return c.tour === activeRoundId && c.hasScores && c.status !== 'Elimine';
    }).sort((a, b) => b.total - a.total);
    
    // Afficher le podium
    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()">
                <span></span>
                <span></span>
                <span></span>
            </div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()">
                        <div class="toggle-slider"></div>
                    </div>
                </div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        
        <h2 style="text-align: center; margin-bottom: var(--spacing); color: var(--text-color);">
            🏆 Résultats du Repêchage
        </h2>
        
        <p style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);">
            Tour : ${activeRoundName}
        </p>
        
        <div style="max-width: 800px; margin: 0 auto; background: var(--card-bg); border-radius: var(--radius); padding: var(--spacing); box-shadow: var(--shadow-md);">
            <table style="width: 100%; border-collapse: collapse;">
                <thead>
                    <tr style="background: var(--neutral-color); color: white;">
                        <th style="padding: 15px; text-align: center; border: 1px solid var(--border-color);">Rang</th>
                        <th style="padding: 15px; text-align: left; border: 1px solid var(--border-color);">Candidat</th>
                        <th style="padding: 15px; text-align: center; border: 1px solid var(--border-color);">Score</th>
                    </tr>
                </thead>
                <tbody id="podium-body-jury">
                </tbody>
            </table>
        </div>
        
        <div style="display: flex; justify-content: center; margin-top: var(--spacing);">
            <button onclick="logout()" style="max-width: 400px; padding: 15px 40px; font-size: 1.1em; background: var(--danger-color); color: white; border: none; border-radius: var(--radius); cursor: pointer; font-weight: 600;">
                ✓ Terminer
            </button>
        </div>
    `;
    
    // Initialiser le thème
    initTheme();
    
    // Remplir le tableau
    const tbody = document.getElementById('podium-body-jury');
    candidateScores.forEach((c, i) => {
        const row = tbody.insertRow();
        
        // Appliquer les styles selon le rang
        if (i === 0) {
            row.style.background = 'linear-gradient(135deg, gold 0%, #ffed4e 100%)';
            row.style.fontWeight = 'bold';
        } else if (i === 1) {
            row.style.background = 'linear-gradient(135deg, silver 0%, #e0e0e0 100%)';
            row.style.fontWeight = 'bold';
        } else if (i === 2) {
            row.style.background = 'linear-gradient(135deg, #cd7f32 0%, #b87333 100%)';
            row.style.fontWeight = 'bold';
            row.style.color = 'white';
        }
        
        const cellRank = row.insertCell();
        cellRank.textContent = i + 1;
        cellRank.style.padding = '15px';
        cellRank.style.textAlign = 'center';
        cellRank.style.border = '1px solid var(--border-color)';
        cellRank.style.color = i <= 1 ? '#212529' : (i === 2 ? 'white' : 'var(--text-color)');
        
        const cellName = row.insertCell();
        cellName.textContent = c.name;
        cellName.style.padding = '15px';
        cellName.style.textAlign = 'left';
        cellName.style.border = '1px solid var(--border-color)';
        cellName.style.color = i <= 1 ? '#212529' : (i === 2 ? 'white' : 'var(--text-color)');
        
        const cellScore = row.insertCell();
        cellScore.textContent = c.total;
        cellScore.style.padding = '15px';
        cellScore.style.textAlign = 'center';
        cellScore.style.border = '1px solid var(--border-color)';
        cellScore.style.color = i <= 1 ? '#212529' : (i === 2 ? 'white' : 'var(--text-color)');
    });
}

/**
 * Confirmer et enregistrer les votes du repêchage
 */
async function confirmRepechage() {
    // Vérifier que le nombre de qualifiés correspond exactement au nombre requis
    const expectedCount = getRepechageExpectedQualifiedCount();
    
    if (repechageQualified.length !== expectedCount) {
        await customAlert(`❌ Impossible de valider.\n\nVous devez sélectionner exactement ${expectedCount} candidat(s) qualifié(s).\n\nActuellement : ${repechageQualified.length} qualifié(s)`);
        return;
    }
    
    if (!await customConfirm(`Confirmer et finaliser vos votes ?\n\n✓ ${repechageQualified.length} candidat(s) qualifié(s)\n✗ ${repechageEliminated.length} candidat(s) éliminé(s)\n\nLe statut des candidats sera mis à jour.`)) {
        return;
    }
    
    try {
        // Charger tous les candidats
        const candidatesDoc = await getDoc(doc(db, "candidats", "liste_actuelle"));
        if (!candidatesDoc.exists()) {
            await customAlert('Erreur : Impossible de charger les candidats.');
            return;
        }
        
        let allCandidates = candidatesDoc.data().candidates || [];
        let updatedCount = 0;
        
        // Mettre à jour le statut de chaque candidat selon les votes
        allCandidates = allCandidates.map(candidate => {
            if (isMysteryCandidateForRepechage(candidate.id)) return candidate;
            // Vérifier si ce candidat est dans le tour de repêchage actif
            if (candidate.tour === activeRoundId) {
                if (repechageQualified.includes(candidate.id)) {
                    // Note 1 → Statut Qualifié
                    if (candidate.status !== 'Qualifie') {
                        candidate.status = 'Qualifie';
                        updatedCount++;
                    }
                } else if (repechageEliminated.includes(candidate.id)) {
                    // Note 0 → Statut Éliminé
                    if (candidate.status !== 'Elimine') {
                        candidate.status = 'Elimine';
                        updatedCount++;
                    }
                }
            }
            return candidate;
        });
        
        // Sauvegarder les candidats mis à jour
        await setDoc(doc(db, "candidats", "liste_actuelle"), { candidates: allCandidates });
        
        // Mettre à jour la variable globale
        CANDIDATES = allCandidates;
        
        await customAlert(`✓ Votes finalisés avec succès !\n\n✓ ${repechageQualified.length} candidat(s) qualifié(s)\n✗ ${repechageEliminated.length} candidat(s) éliminé(s)\n📊 ${updatedCount} statut(s) mis à jour`);
        
        // Vérifier si l'option d'affichage du podium après repêchage est activée
        const podiumConfigDoc = await getDoc(doc(db, "config", "podiumSettings"));
        const showPodiumAfterRepechage = podiumConfigDoc.exists() ? podiumConfigDoc.data().showPodiumAfterRepechage : false;
        
        if (showPodiumAfterRepechage) {
            // Afficher l'écran podium
            await showRepechagePodium();
        } else {
            // Déconnecter directement
            logout();
        }
        
    } catch (e) {
        console.error('Erreur lors de la finalisation des votes:', e);
        await customAlert('Erreur lors de la mise à jour des statuts : ' + e.message);
    }
}

/**
 * Interface pour Duels
 */
async function showDuelsInterface() {
    const scoringPage = document.getElementById('scoring-page');
    
    // Charger les candidats du tour actif
    const docSnap = await getDoc(doc(db, "candidats", "liste_actuelle"));
    if (docSnap.exists()) CANDIDATES = docSnap.data().candidates || [];
    
    // Filtrer les candidats du tour actif qui sont "Actif" ou "Reset"
    const activeCandidates = CANDIDATES.filter(c => 
        c.tour === activeRoundId && (c.status === 'Actif' || c.status === 'Reset')
    ).sort((a, b) => parseInt(a.id) - parseInt(b.id));
    
    // Réinitialiser les sélections
    duelCandidate1 = null;
    duelScore1Fond = null;
    duelScore1Forme = null;
    duelCandidate2 = null;
    duelScore2Fond = null;
    duelScore2Forme = null;
    
    // Afficher l'interface avec onglets Notation | Duels | Mon classement (Fond + Forme pour chaque candidat)
    scoringPage.innerHTML = `
        <div class="burger-menu">
            <button type="button" class="jury-help-btn" title="Contacter l'équipe d'organisation" aria-label="Contacter l'équipe d'organisation" onclick="openJuryHelpToAdmin()">?</button>
            <div class="burger-icon" onclick="toggleMenu()">
                <span></span>
                <span></span>
                <span></span>
            </div>
            <div class="burger-menu-content" id="menu-content-scoring">
                <div class="theme-toggle">
                    <span>Mode sombre</span>
                    <div class="toggle-switch" id="theme-toggle-scoring" onclick="toggleTheme()">
                        <div class="toggle-slider"></div>
                    </div>
                </div>
                <div class="menu-item" onclick="syncWithAdmin()">📡 Synchroniser avec l'admin</div>
                <div class="menu-item" onclick="changePassword()">🔑 Changer le mot de passe</div>
                <div class="menu-item" onclick="logout()">🚪 Déconnexion</div>
            </div>
        </div>
        <p id="scoring-round-display" style="text-align: center; color: var(--text-secondary); margin-bottom: var(--spacing);"></p>
        <h2 style="text-align: center; margin-bottom: var(--spacing);">Jury: <span id="current-jury-display"></span></h2>
        <div class="jury-tabs-bar">
            <button type="button" class="jury-tab-btn active" data-jury-tab="notation">Notation</button>
            <button type="button" class="jury-tab-btn" data-jury-tab="duels">Gagnants de duel</button>
            <button type="button" class="jury-tab-btn" data-jury-tab="mon-classement">Mon classement</button>
        </div>
        <div id="jury-tab-notation" class="jury-tab-content active">
            <p class="jury-notation-intro">Duel — Notez les deux candidats : Fond et Forme pour chacun (0 à 20 par critère).</p>
            <div class="jury-notation-cols">
                <div class="jury-notation-card">
                    <label for="duel-candidate-1" class="card-title">Candidat 1</label>
                    <select id="duel-candidate-1">
                        <option value="">-- Choisir --</option>
                        ${activeCandidates.map(c => `<option value="${c.id}">${c.id} - ${c.name}</option>`).join('')}
                    </select>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Fond / Argumentation</label>
                        <div class="score-grid" id="duel-grid-fond-1"></div>
                        <p id="duel-display-1-fond" class="selection-info">Note Fond : -</p>
                </div>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Forme / Éloquence</label>
                        <div class="score-grid" id="duel-grid-forme-1"></div>
                        <p id="duel-display-1-forme" class="selection-info">Note Forme : -</p>
                    </div>
                </div>
                <div class="jury-notation-card">
                    <label for="duel-candidate-2" class="card-title">Candidat 2</label>
                    <select id="duel-candidate-2">
                        <option value="">-- Choisir --</option>
                        ${activeCandidates.map(c => `<option value="${c.id}">${c.id} - ${c.name}</option>`).join('')}
                    </select>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Fond / Argumentation</label>
                        <div class="score-grid" id="duel-grid-fond-2"></div>
                        <p id="duel-display-2-fond" class="selection-info">Note Fond : -</p>
                </div>
                    <hr class="jury-notation-sep">
                    <div class="control-group">
                        <label>Forme / Éloquence</label>
                        <div class="score-grid" id="duel-grid-forme-2"></div>
                        <p id="duel-display-2-forme" class="selection-info">Note Forme : -</p>
                    </div>
                </div>
            </div>
            <button id="duel-validate-button" class="jury-notation-validate" disabled>Valider le duel</button>
        </div>
        <div id="jury-tab-duels" class="jury-tab-content">
            <p id="jury-duels-message" style="text-align: center; color: var(--text-secondary);">Chargement des duels…</p>
            <div id="jury-duels-list" style="display: none;"></div>
        </div>
        <div id="jury-tab-mon-classement" class="jury-tab-content">
            <p style="text-align: center; color: var(--text-secondary); margin-bottom: 15px;">Votre classement personnel : 5 premières positions (1 à 5). Chaque menu propose tous les candidats ; si vous placez un candidat à une autre position, son ancienne position se vide.</p>
            <table id="jury-mon-classement-table" style="width: 100%; border-collapse: collapse;">
                <thead><tr style="background: var(--neutral-color); color: white;"><th style="padding: 12px; text-align: center;">Position</th><th style="padding: 12px; text-align: left;">Candidat</th></tr></thead>
                <tbody id="jury-mon-classement-body"></tbody>
            </table>
        </div>
    `;
    setupJuryTabs();
    document.getElementById('current-jury-display').textContent = currentJuryDisplayName;
    const roundDisplay = document.getElementById('scoring-round-display');
    if (roundDisplay) {
        roundDisplay.textContent = activeRoundName ? `Tour en cours : ${activeRoundName}` : '';
    }
    initTheme();
    createDuelGridsTwo();
    
    document.getElementById('duel-candidate-1').addEventListener('change', (e) => {
        duelCandidate1 = e.target.value || null;
        checkDuelValidation();
    });
    document.getElementById('duel-candidate-2').addEventListener('change', (e) => {
        duelCandidate2 = e.target.value || null;
        checkDuelValidation();
    });
    document.getElementById('duel-validate-button').addEventListener('click', confirmDuel);
}

/**
 * Vérifier si le duel peut être validé (Fond + Forme 0-20 pour les deux candidats).
 */
function checkDuelValidation() {
    const validateBtn = document.getElementById('duel-validate-button');
    if (!validateBtn) return;
    const c1Ok = duelCandidate1 && duelCandidate1 !== duelCandidate2 &&
        duelScore1Fond != null && duelScore1Forme != null;
    const c2Ok = duelCandidate2 &&
        duelScore2Fond != null && duelScore2Forme != null;
    const ok = c1Ok && c2Ok;
    validateBtn.disabled = !ok;
    validateBtn.style.opacity = ok ? '1' : '0.6';
}

/**
 * Confirmer le duel (Fond + Forme 0-20 pour chaque candidat).
 */
async function confirmDuel() {
    const candidate1 = CANDIDATES.find(c => c.id === duelCandidate1);
    const candidate2 = CANDIDATES.find(c => c.id === duelCandidate2);
    const msg = `Confirmer ce duel ?\n\n${candidate1?.name || duelCandidate1} : Fond ${duelScore1Fond} / Forme ${duelScore1Forme}\n${candidate2?.name || duelCandidate2} : Fond ${duelScore2Fond} / Forme ${duelScore2Forme}`;
    if (!await customConfirm(msg)) {
        return;
    }
    try {
        const juryDoc = await getDoc(doc(db, "accounts", currentJuryName));
        const juryName = juryDoc.exists() ? juryDoc.data().name : currentJuryName;
        const s1 = Number(duelScore1Fond);
        const s2 = Number(duelScore1Forme);
        const s3 = Number(duelScore2Fond);
        const s4 = Number(duelScore2Forme);
        const scoreBase = (s1, s2) => ((s1 === 'EL' || s2 === 'EL') ? 0 : Number(s1) + Number(s2)); // duel : fond et forme coef 1
        const scores = [
            { juryId: currentJuryName, juryName, candidateId: duelCandidate1, roundId: activeRoundId, score1: s1, score2: s2, score_base: scoreBase(s1, s2), timestamp: new Date() },
            { juryId: currentJuryName, juryName, candidateId: duelCandidate2, roundId: activeRoundId, score1: s3, score2: s4, score_base: scoreBase(s3, s4), timestamp: new Date() }
        ];
        for (const scoreData of scores) {
            const q = query(collection(db, "scores"), where("candidateId", "==", scoreData.candidateId), where("juryId", "==", currentJuryName), where("roundId", "==", activeRoundId));
            const existingScores = await getDocs(q);
            if (!existingScores.empty) {
                await setDoc(doc(db, "scores", existingScores.docs[0].id), scoreData);
            } else {
                await addDoc(collection(db, "scores"), scoreData);
            }
        }
        await customAlert("✓ Duel enregistré avec succès !");
        setTimeout(async () => {
            await checkAndQualifyCandidateFromJury(duelCandidate1);
            await checkAndQualifyCandidateFromJury(duelCandidate2);
        }, 500);
        showDuelsInterface();
    } catch (e) {
        await customAlert("Erreur lors de l'enregistrement : " + e.message);
    }
}

window.openJuryHelpToAdmin = function() {
    const modal = document.getElementById('jury-help-modal');
    const ta = document.getElementById('jury-help-message');
    const status = document.getElementById('jury-help-send-status');
    if (!modal) return;
    if (ta) ta.value = '';
    if (status) status.textContent = '';
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => { if (ta) ta.focus(); }, 50);
};

window.closeJuryHelpToAdmin = function() {
    const modal = document.getElementById('jury-help-modal');
    if (!modal) return;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
};

window.sendJuryHelpToAdmin = async function() {
    const ta = document.getElementById('jury-help-message');
    const status = document.getElementById('jury-help-send-status');
    const sendBtn = document.querySelector('.jury-help-send-btn');
    const message = (ta && ta.value || '').trim();
    if (!message) {
        if (status) status.textContent = 'Écrivez un message.';
        return;
    }

    const idPage = document.getElementById('identification-page');
    const onIdentification = !currentJuryName || !!(idPage && idPage.classList.contains('active'));
    let fromName = currentJuryDisplayName || currentJuryName || '';
    if (onIdentification || !fromName) {
        const nameInput = document.getElementById('jury-name-input');
        fromName = (nameInput && nameInput.value.trim()) || 'Écran d\'identification';
    }
    const participantKey = currentJuryName || JURY_MSG_IDENTIFICATION_ID;
    const now = Date.now();

    if (sendBtn) sendBtn.disabled = true;
    if (status) status.textContent = 'Envoi…';
    try {
        await addDoc(collection(db, 'admin_inbox'), {
            message,
            fromType: (onIdentification || !currentJuryName) ? 'identification' : 'jury',
            fromName,
            fromJuryId: currentJuryName || null,
            participantKey,
            status: 'open',
            toastDismissed: false,
            unreadAdmin: true,
            unreadJury: false,
            messages: [{ from: 'jury', text: message, atMs: now }],
            lastMessageAtMs: now,
            createdAt: serverTimestamp(),
            createdAtMs: now
        });
        if (status) status.textContent = '✓ Message envoyé';
        setTimeout(() => closeJuryHelpToAdmin(), 700);
        setupJuryDiscussionListener();
    } catch (e) {
        console.error('sendJuryHelpToAdmin', e);
        if (status) status.textContent = '';
        if (typeof customAlert === 'function') {
            await customAlert('Impossible d\'envoyer le message : ' + (e.message || e));
        }
    } finally {
        if (sendBtn) sendBtn.disabled = false;
    }
};

let juryDiscussionListener = null;
const juryMinimizedDiscussionIds = new Set();

function getJuryDiscussionParticipantKey() {
    if (currentJuryName) return currentJuryName;
    return JURY_MSG_IDENTIFICATION_ID;
}

function setupJuryDiscussionListener() {
    const participantKey = getJuryDiscussionParticipantKey();
    if (!participantKey) return;
    if (juryDiscussionListener) {
        juryDiscussionListener();
        juryDiscussionListener = null;
    }
    const qDisc = query(
        collection(db, 'admin_inbox'),
        where('participantKey', '==', participantKey)
    );
    juryDiscussionListener = onSnapshot(qDisc, (snap) => {
        const items = [];
        snap.forEach(docSnap => {
            const data = docSnap.data() || {};
            if ((data.status || 'open') === 'closed') return;
            items.push({ id: docSnap.id, ...data });
        });
        items.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        renderJuryDiscussionPanels(items);
    }, (err) => {
        console.error('juryDiscussionListener', err);
    });
}

function stopJuryDiscussionListener() {
    if (juryDiscussionListener) {
        juryDiscussionListener();
        juryDiscussionListener = null;
    }
    juryMinimizedDiscussionIds.clear();
    const root = document.getElementById('jury-discussion-root');
    if (root) root.innerHTML = '';
}

window.minimizeJuryDiscussion = function(msgId) {
    if (!msgId) return;
    juryMinimizedDiscussionIds.add(msgId);
    const root = document.getElementById('jury-discussion-root');
    if (!root) return;
    // Re-render from last snapshot via forcing listener isn't available; update DOM directly
    const panel = root.querySelector(`.jury-discussion-panel[data-discussion-id="${msgId}"]`);
    if (panel) panel.remove();
    let chip = root.querySelector(`.jury-discussion-chip[data-discussion-id="${msgId}"]`);
    if (!chip) {
        chip = document.createElement('div');
        chip.className = 'jury-discussion-chip';
        chip.setAttribute('data-discussion-id', msgId);
        chip.setAttribute('role', 'button');
        chip.tabIndex = 0;
        chip.innerHTML = `<span>Discussion en cours</span><span aria-hidden="true">💬</span>`;
        chip.onclick = () => reopenJuryDiscussion(msgId);
        chip.onkeydown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                reopenJuryDiscussion(msgId);
            }
        };
        root.appendChild(chip);
    }
};

window.reopenJuryDiscussion = function(msgId) {
    if (!msgId) return;
    juryMinimizedDiscussionIds.delete(msgId);
    // Relancer un rendu en re-souscrivant n'est pas nécessaire : on force via getDoc
    refreshJuryDiscussionPanels();
};

async function refreshJuryDiscussionPanels() {
    const participantKey = getJuryDiscussionParticipantKey();
    if (!participantKey) return;
    try {
        const qDisc = query(
            collection(db, 'admin_inbox'),
            where('participantKey', '==', participantKey)
        );
        const snap = await getDocs(qDisc);
        const items = [];
        snap.forEach(docSnap => {
            const data = docSnap.data() || {};
            if ((data.status || 'open') === 'closed') return;
            items.push({ id: docSnap.id, ...data });
        });
        items.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        renderJuryDiscussionPanels(items);
    } catch (e) {
        console.error('refreshJuryDiscussionPanels', e);
    }
}

function renderJuryDiscussionPanels(items) {
    const root = document.getElementById('jury-discussion-root');
    if (!root) return;
    const openIds = new Set(items.map(i => i.id));
    root.querySelectorAll('.jury-discussion-panel, .jury-discussion-chip').forEach(el => {
        const id = el.getAttribute('data-discussion-id');
        if (id && !openIds.has(id)) el.remove();
    });

    items.forEach(item => {
        // Nouvelle réponse admin → rouvrir automatiquement le panneau
        if (item.unreadJury) {
            juryMinimizedDiscussionIds.delete(item.id);
        }

        const minimized = juryMinimizedDiscussionIds.has(item.id);
        const existingPanel = root.querySelector(`.jury-discussion-panel[data-discussion-id="${item.id}"]`);
        const existingChip = root.querySelector(`.jury-discussion-chip[data-discussion-id="${item.id}"]`);

        if (minimized) {
            if (existingPanel) existingPanel.remove();
            let chip = existingChip;
            if (!chip) {
                chip = document.createElement('div');
                chip.className = 'jury-discussion-chip';
                chip.setAttribute('data-discussion-id', item.id);
                chip.setAttribute('role', 'button');
                chip.tabIndex = 0;
                chip.onclick = () => reopenJuryDiscussion(item.id);
                chip.onkeydown = (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        reopenJuryDiscussion(item.id);
                    }
                };
                root.appendChild(chip);
            }
            chip.className = 'jury-discussion-chip' + (item.unreadJury ? ' has-unread' : '');
            chip.innerHTML = `<span>Discussion en cours${item.unreadJury ? ' · nouveau' : ''}</span><span aria-hidden="true">💬</span>`;
            return;
        }

        if (existingChip) existingChip.remove();

        let panel = existingPanel;
        const msgs = Array.isArray(item.messages) && item.messages.length
            ? item.messages
            : [{ from: 'jury', text: item.message || '', atMs: item.createdAtMs || Date.now() }];
        const composing = panel && panel.querySelector('textarea') === document.activeElement;
        const draft = composing ? panel.querySelector('textarea').value : '';

        const threadHtml = msgs.map(m => {
            const mine = m.from !== 'admin';
            const who = mine ? 'Vous' : 'Equipe d\'organisation';
            const t = m.atMs ? new Date(m.atMs).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
            return `<div class="jury-discussion-row ${mine ? 'mine' : 'admin'}">
                <div class="jury-discussion-bubble">
                    <span class="jury-discussion-bubble-meta">${who}${t ? ' · ' + escapeJuryToastHtml(t) : ''}</span>
                    <span class="jury-discussion-bubble-text">${escapeJuryToastHtml(m.text || '')}</span>
                </div>
            </div>`;
        }).join('');

        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'jury-discussion-panel';
            panel.setAttribute('data-discussion-id', item.id);
            root.appendChild(panel);
        }

        panel.innerHTML = `
            <div class="jury-discussion-header">
                <span>Discussion avec l'organisation</span>
                <button type="button" class="jury-discussion-close-btn" title="Réduire" aria-label="Réduire">×</button>
            </div>
            <div class="jury-discussion-thread">${threadHtml}</div>
            <div class="jury-discussion-compose">
                <textarea rows="2" placeholder="Votre réponse…"></textarea>
                <button type="button">Envoyer</button>
            </div>
        `;
        const threadEl = panel.querySelector('.jury-discussion-thread');
        if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;
        const ta = panel.querySelector('textarea');
        if (ta && draft) ta.value = draft;
        const closeBtn = panel.querySelector('.jury-discussion-close-btn');
        if (closeBtn) closeBtn.onclick = () => minimizeJuryDiscussion(item.id);
        const btn = panel.querySelector('.jury-discussion-compose button');
        if (btn) {
            btn.onclick = () => {
                const text = (ta && ta.value || '').trim();
                if (!text) return;
                replyJuryDiscussion(item.id, text);
            };
        }
        if (item.unreadJury) {
            markJuryDiscussionRead(item.id);
        }
    });
}

async function markJuryDiscussionRead(msgId) {
    try {
        await updateDoc(doc(db, 'admin_inbox', msgId), { unreadJury: false });
    } catch (e) {
        console.error('markJuryDiscussionRead', e);
    }
}

async function replyJuryDiscussion(msgId, text) {
    if (!msgId || !text) return;
    try {
        const ref = doc(db, 'admin_inbox', msgId);
        const snap = await getDoc(ref);
        if (!snap.exists()) return;
        const data = snap.data() || {};
        if ((data.status || 'open') === 'closed') {
            if (typeof customAlert === 'function') await customAlert('Cette discussion est terminée.');
            return;
        }
        const messages = Array.isArray(data.messages) ? [...data.messages] : [];
        if (!messages.length && data.message) {
            messages.push({ from: 'jury', text: data.message, atMs: data.createdAtMs || Date.now() });
        }
        messages.push({ from: 'jury', text, atMs: Date.now() });
        await updateDoc(ref, {
            messages,
            lastMessageAtMs: Date.now(),
            unreadAdmin: true,
            unreadJury: false,
            toastDismissed: false
        });
    } catch (e) {
        console.error('replyJuryDiscussion', e);
        if (typeof customAlert === 'function') {
            await customAlert('Impossible d\'envoyer la réponse : ' + (e.message || e));
        }
    }
}

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const modal = document.getElementById('jury-help-modal');
    if (modal && modal.style.display !== 'none') closeJuryHelpToAdmin();
});

initJuryTutorial({
    fetchDefaultPassword: async () => {
        const snap = await getDoc(doc(db, 'config', 'juryDefaults'));
        return snap.exists() ? (snap.data().defaultPassword || '') : '';
    }
});

checkSessionAndStart();

// La liste des candidats est synchronisée en temps réel via Firebase onSnapshot (setupRealtimeListeners).
// Plus besoin de rafraîchissement périodique.
