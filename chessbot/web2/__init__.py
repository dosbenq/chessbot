"""The second, richer play interface (issue #155).

``service.py`` is the referee for any number of concurrent games (no HTTP),
``server.py`` the standard-library HTTP layer with a server-sent event stream,
and ``static/`` the plain HTML, CSS and JavaScript page. Chess rules stay with
python-chess on the server; the page only draws what the server describes.
"""
