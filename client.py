import json
import time
import socketio
import jwt

SERVER_URL = "https://matchmaking.bazzite.ir/socket.io"
PRIVATE_KEY_FILE = "private.pem"
USERNAME = input("Enter your username: ").strip()

sio = socketio.Client(logger=False, engineio_logger=False)


def create_jwt():
    with open(PRIVATE_KEY_FILE, "rb") as f:
        private_key = f.read()

    

    payload = {
        "username": USERNAME,
        "iat": int(time.time()),
    }

    return jwt.encode(payload, private_key, algorithm="RS256")


@sio.event
def connect():
    print(f"Connected to {SERVER_URL}")

    token = create_jwt()

    # Initial authentication payload
    sio.emit(
        "auth",
        token,
        callback=ack_callback,
    )


@sio.event
def disconnect():
    print("Disconnected")


@sio.on("*")
def catch_all(event, *args):
    print("\n=== EVENT RECEIVED ===")
    print("Event :", event)
    print("Data  :", args[0] if len(args) == 1 else args)
    print("======================\n")


def ack_callback(*args):
    print("\n=== ACK RECEIVED ===")
    print(args[0] if len(args) == 1 else args)
    print("====================\n")


def parse_message(text):
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


def main():
    sio.connect(SERVER_URL)

    try:
        while sio.connected:
            event = input("Event (or 'quit'): ").strip()

            if event.lower() in ("quit", "exit"):
                break

            message = input("Message: ")
            payload = parse_message(message)

            sio.emit(event, payload, callback=ack_callback)

    except KeyboardInterrupt:
        pass
    finally:
        sio.disconnect()


if __name__ == "__main__":
    main()
