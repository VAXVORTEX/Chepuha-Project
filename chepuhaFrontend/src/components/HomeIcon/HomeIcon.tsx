import { useState } from "react";
import homeImage from "../../assets/images/icon_home.png";

interface HomeIconProps {
    onClick: () => void;
    className?: string;
}

const HomeIcon = ({ onClick, className }: HomeIconProps) => {
    const [pressed, setPressed] = useState(false);
    const release = () => setPressed(false);
    return (
        <div
            className={(className || "") + (pressed ? " home-pressed" : "")}
            onClick={onClick}
            onPointerDown={() => setPressed(true)}
            onPointerUp={release}
            onPointerLeave={release}
            onPointerCancel={release}
            onContextMenu={(e) => e.preventDefault()}
            role="button"
            aria-label="На головну"
            style={{ touchAction: "manipulation", cursor: "pointer" }}
        >
            <img src={homeImage} alt="Home" draggable={false} />
        </div>
    );
};
export default HomeIcon;
