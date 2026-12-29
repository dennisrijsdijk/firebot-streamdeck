# Firebot for Elgato Stream Deck

> [!IMPORTANT]
> This project is not affiliated with or endorsed by crowbartools, creators of Firebot.
> <br />
> Please direct bug reports and feature requests to [the issue tracker](https://github.com/dennisrijsdijk/firebot-streamdeck/issues) and support questions to [the Q&A and Support Requests discussion](https://github.com/dennisrijsdijk/firebot-streamdeck/discussions/categories/q-a-and-support).

### Documentation for users can be found [on the wiki](https://github.com/dennisrijsdijk/firebot-streamdeck/wiki)

The plugin writes diagnostics to the `logs` directory inside its installed plugin folder.
Debug logging is on by default. It includes instance configuration, connection attempts,
Firebot request timings, and the option labels and IDs sent to the property inspector.
Set `FIREBOT_LOG_LEVEL=trace` in the plugin process environment for raw Stream Deck SDK
messages and action settings.
