import React from "react";
import classNames from "classnames";
import styles from "./HistoryScreen.module.scss";
import { SavedGame } from "../../hooks/useHistory";
import { useLanguage } from "../../contexts/LanguageContext";
import iconHome from "../../assets/images/icon_home.png";

interface HistoryScreenProps {
    games: SavedGame[];
    onSelectGame: (game: SavedGame) => void;
    onHome: () => void;
}

const HistoryScreen: React.FC<HistoryScreenProps> = ({ games, onSelectGame, onHome }) => {
    const { t } = useLanguage();
    return (
        <div className={classNames(styles.wrapper, styles.historyPhase, "history-view")}>
            <div className={styles.container}>
                <div className={styles.box}>
                    <h2 className={styles.title}>{t('HISTORY_24H')}</h2>
                    <div className={styles.list}>
                        {!Array.isArray(games) || games.length === 0 ? (
                            <p className={styles.emptyText}>{t('NO_HISTORY')}</p>
                        ) : (
                            games.filter(g => g && g.id).map((g) => (
                                <div key={g.id} className={styles.gameItem} onClick={() => onSelectGame(g)}>
                                    <div className={styles.gameInfo}>
                                        <span className={styles.date}>{g.date}</span>
                                        <span className={styles.room}>{t('ROOM')}: {g.roomCode}</span>
                                        <div className={styles.host}>
                                            {t('HOST')}: <span className="notranslate" translate="no" style={{ color: '#000' }}>{g.hostName}</span>
                                        </div>
                                    </div>
                                    <div className={styles.arrow}>▶</div>
                                </div>
                            ))
                        )}
                    </div>
                    <div className={styles.actions}>
                        <button
                            className={styles.GoBackButton}
                            onClick={onHome}
                            aria-label={String(t('BACK_TO_MENU' as any) || 'Назад')}
                            title={String(t('BACK_TO_MENU' as any) || 'Назад')}
                        >
                            <img src={iconHome} alt="" className={styles.homeImg} />
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default HistoryScreen;