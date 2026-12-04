'''Run locally:  python -m app   (opens the browser; use --no-browser to skip)'''
import socket
import sys
import threading
import webbrowser

import uvicorn


def free_port(start=8090):
    for port in range(start, start + 20):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', port)) != 0:
                return port
    sys.exit('No free port found.')


def main():
    port = free_port()
    url = 'http://127.0.0.1:{}/'.format(port)
    print('Solar check is running at ' + url)
    print('Close this window or press Ctrl+C to stop it.')
    if '--no-browser' not in sys.argv:
        threading.Timer(1.5, webbrowser.open, [url]).start()
    uvicorn.run('app.main:app', host='127.0.0.1', port=port, log_level='warning')


if __name__ == '__main__':
    main()
