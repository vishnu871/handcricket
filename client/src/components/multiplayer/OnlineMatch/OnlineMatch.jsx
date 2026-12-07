import { useCallback, useState } from "react";
import { Hand, Lock, LogOut, Play, RotateCcw, ShieldCheck } from "lucide-react";

import StadiumScene from "../../stadium/StadiumScene/StadiumScene";
import Scoreboard from "../../scoreboard/Scoreboard/Scoreboard";
import PlayerCamera from "../../camera/PlayerCamera/PlayerCamera";
import HandGesturePanel from "../../camera/HandGesturePanel/HandGesturePanel";
import MatchStatus from "../../game/MatchStatus/MatchStatus";
import MatchCommentary from "../../game/MatchCommentary/MatchCommentary";
import BallResult from "../../game/BallResult/BallResult";
import { HAND_VALUES } from "../../../services/game/handCricketEngine";

import "../../game/MatchControls/MatchControls.css";
import "../../../pages/Home/Home.css";
import "./OnlineMatch.css";

function NumberPicker({ choice, locked, disabled, onChoose }) {
  return (
    <div className="match-number-grid">
      {HAND_VALUES.map((number) => (
        <button
          key={number}
          type="button"
          className={choice === number ? "selected" : ""}
          onClick={() => onChoose(number)}
          aria-pressed={choice === number}
          disabled={locked || disabled}
        >
          {number}
        </button>
      ))}
    </div>
  );
}

// One delivery. Remount (via key) for every ball so the previous choice is cleared.
function BallControls({ myId, iAmBatting, lockedIn, opponentName, disabled, localStream, onLockIn }) {
  const [choice, setChoice] = useState(null);
  const locked = lockedIn.includes(myId);
  const opponentLocked = lockedIn.some((id) => id !== myId);

  const handleGesture = useCallback((value) => {
    if (!locked) setChoice(value);
  }, [locked]);

  return (
    <section className="match-controls">
      <div className="match-controls-heading">
        <div>
          <span>{iAmBatting ? "YOU ARE BATTING" : "YOU ARE BOWLING"}</span>
          <h3>{iAmBatting ? "CHOOSE YOUR RUNS" : "CHOOSE YOUR BALL"}</h3>
        </div>
        <Hand size={27} />
      </div>

      <NumberPicker choice={choice} locked={locked} disabled={disabled} onChoose={setChoice} />

      <HandGesturePanel stream={localStream} disabled={locked} onGesture={handleGesture} />

      <button
        className="match-play-button"
        type="button"
        disabled={choice === null || locked || disabled}
        onClick={() => onLockIn(choice)}
      >
        <Lock size={19} />
        {locked ? "LOCKED IN" : "LOCK IN NUMBER"}
      </button>

      <p className="online-match-wait">
        {locked
          ? opponentLocked
            ? "Both numbers are in..."
            : `Waiting for ${opponentName} to lock in.`
          : opponentLocked
            ? `${opponentName} has locked in. Your turn.`
            : "Your number stays hidden until both players lock in."}
      </p>
    </section>
  );
}

export default function OnlineMatch({
  room,
  myPlayer,
  opponent,
  localStream,
  remoteStream,
  ballEvent,
  loading,
  error,
  notice,
  onSelectNumber,
  onStartSecondInnings,
  onRematch,
  onLeave,
}) {
  const match = room.match;
  const myId = room.myPlayerId;
  const [dismissedBallId, setDismissedBallId] = useState(null);
  const ballVisible = Boolean(ballEvent) && ballEvent.id !== dismissedBallId;
  const ballEventId = ballEvent?.id ?? null;

  const handleResultComplete = useCallback(() => setDismissedBallId(ballEventId), [ballEventId]);

  const battingPlayer = match.players[match.battingPlayerId];
  const bowlingPlayer = match.players[match.bowlingPlayerId];
  const iAmBatting = battingPlayer.playerId === myId;
  const opponentName = opponent?.name || "your opponent";
  const opponentConnected = opponent?.connected !== false;
  const iVotedRematch = room.rematchVotes.includes(myId);

  const streamFor = (playerId) => (playerId === myId ? localStream : remoteStream);

  const iWon = match.winner && match.players[match.winner].playerId === myId;

  return (
    <main className="home-page">
      <header className="home-header">
        <div className="home-brand">
          <div className="home-brand-icon">🏏</div>
          <div>
            <h1>HAND CRICKET</h1>
            <span>ROOM {room.roomCode}</span>
          </div>
        </div>

        <div className="home-header-right">
          <ShieldCheck size={17} />
          <span>{myPlayer?.name?.toUpperCase()} VS {opponent?.name?.toUpperCase()}</span>
        </div>
      </header>

      <div className="home-content">
        <div className="home-title">
          <div>
            <span>WELCOME TO THE ARENA</span>
            <h2>LET THE GAME BEGIN.</h2>
          </div>
          <MatchStatus status={match.status} />
        </div>

        {!opponentConnected && (
          <p className="online-match-banner">
            {opponentName} disconnected. The match is paused and will continue if they return.
          </p>
        )}
        {notice && <p className="online-match-banner online-match-notice">{notice}</p>}
        {error && <p className="online-match-banner online-match-error">{error}</p>}

        <Scoreboard match={match} />

        <section className="home-stadium-section">
          <div className="home-section-heading">
            <h3>THE CRICKET GROUND</h3>
            <span>MAIN STADIUM VIEW</span>
          </div>
          <StadiumScene players={match.players} matchState={match} />
        </section>

        <section className="home-players">
          <div className="home-section-heading">
            <h3>PLAYERS</h3>
            <span>CAMERA CONNECTIONS</span>
          </div>
          <div className="home-camera-grid">
            <PlayerCamera
              player={battingPlayer.name}
              role={`${battingPlayer.team} · Batsman`}
              stream={streamFor(battingPlayer.playerId)}
              muted={battingPlayer.playerId === myId}
            />
            <PlayerCamera
              player={bowlingPlayer.name}
              role={`${bowlingPlayer.team} · Bowler`}
              stream={streamFor(bowlingPlayer.playerId)}
              muted={bowlingPlayer.playerId === myId}
            />
          </div>
        </section>

        <section className="home-gameplay">
          <div className="home-section-heading">
            <h3>PLAY THE GAME</h3>
            <span>ONLINE MATCH</span>
          </div>

          {match.status === "playing" && (
            <BallControls
              key={`${match.inningsNumber}-${match.currentInnings.balls}`}
              myId={myId}
              iAmBatting={iAmBatting}
              lockedIn={room.lockedIn}
              opponentName={opponentName}
              disabled={loading || !opponentConnected}
              localStream={localStream}
              onLockIn={onSelectNumber}
            />
          )}

          {match.status === "innings_break" && (
            <section className="match-controls match-innings-break">
              <h3>INNINGS COMPLETE!</h3>
              <p>{match.resultMessage}</p>
              <button type="button" onClick={onStartSecondInnings}>
                <Play size={18} />
                START SECOND INNINGS
              </button>
            </section>
          )}

          {match.status === "completed" && (
            <section className="match-controls match-completed">
              <h3>{match.winner ? (iWon ? "YOU WON!" : "YOU LOST") : "MATCH TIED!"}</h3>
              <p>{match.resultMessage}</p>
              <button type="button" onClick={onRematch} disabled={iVotedRematch}>
                <RotateCcw size={18} />
                {iVotedRematch ? `WAITING FOR ${opponentName.toUpperCase()}` : "PLAY AGAIN"}
              </button>
              {!iVotedRematch && room.rematchVotes.length > 0 && (
                <p className="online-match-wait">{opponentName} wants a rematch.</p>
              )}
            </section>
          )}

          <div className="online-match-leave">
            <button type="button" onClick={onLeave}>
              <LogOut size={16} />
              LEAVE ROOM
            </button>
          </div>
        </section>

        <MatchCommentary match={match} />
      </div>

      <footer className="home-footer">
        HAND CRICKET ARENA
        <span>•</span>
        MADE FOR THE LOVE OF CRICKET
      </footer>

      <BallResult
        result={ballVisible ? ballEvent.result : null}
        visible={ballVisible}
        onComplete={handleResultComplete}
      />
    </main>
  );
}
